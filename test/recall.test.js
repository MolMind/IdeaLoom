import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';
import { changeGrant, recall } from '../src/recall.js';
import { backupGraph, restoreGraph } from '../src/graph-backup.js';

const codex = 'codex', dsh = 'deepseek-harness';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'idealoom-recall-'));
  const file = join(root,'capture.sqlite'), dir = join(root,'graph');
  const store = openCaptureStore(file);
  t.after(()=>{store.close(); rmSync(root,{recursive:true,force:true});});
  let n=0;
  function publish(harness,title,detail='保持原有结论',links=[],count=1) {
    const {id} = loomConnection(harness);
    const turn = 't'+ ++n;
    store.remember(id,'s',turn,'private prompt');
    store.ready(id,'s',turn,'private answer','model');
    store.claim(id,turn);
    const nodes = Array.from({length:count},(_,i)=>({id:'c'+i,title:'结论',type:'决策',detail,
      source:{session:'s',turn,from:'user',quote:'private prompt'},confirmation:'confirmed',position:{x:i*300,y:0}}));
    const changes = title ? [{id:null,baseRevision:0,links,canvas:{title,summary:title,nodes,relations:[]}}] : [];
    return store.publishGraph(id,changes,turn).topics[0];
  }
  for (const h of [codex,dsh]) {
    store.attach(loomConnection(h),dir);
    assert.throws(()=>recall(file,dir,h,{query:'测试'}),/未连接/);
    publish(h);
  }
  return {file,dir,root,store,publish,find:(h,query,opts={})=>recall(file,dir,h,{query,...opts}),
    grant:(reader,owner,allow=true)=>changeGrant(file,dir,reader,owner,allow)};
}

for (const [a,b] of [[codex,dsh],[dsh,codex]]) test(a+' → '+b+' → 原宿主，授权按方向，撤销与重连不沿用',t=>{
  const {store,dir,grant,find,publish}=fixture(t);
  const old=publish(a,'VerseNotch 插件共创');
  assert.equal(find(b,'VerseNotch').status,'empty');
  grant(b,a);
  const result=find(b,'versenotch 插件共创');
  assert.equal(result.topics[0].editable,false);
  assert.doesNotMatch(JSON.stringify(result),/private prompt|source|evidence/);
  const next=publish(b,'抽样评审','抽取十个样例',[{to:old.id,kind:'接续'}]);
  assert.equal(find(a,'抽样评审').status,'empty');
  grant(a,b);
  assert.deepEqual(find(a,'VerseNotch').topics.map(t=>t.id),[old.id,next.id]);
  assert.deepEqual(find(b,'抽样评审').topics.map(t=>t.id),[next.id,old.id]);
  assert.equal(store.graph(loomConnection(a).id,old.id).snapshot.revision,1);
  grant(b,a,false);
  assert.equal(find(b,'VerseNotch').status,'empty');
  store.detach(loomConnection(b).id);
  assert.throws(()=>find(b,'抽样评审'),/未连接/);
  store.attach(loomConnection(b),dir);
  publish(b);
  assert.equal(find(a,'抽样评审').status,'empty');
});

test('只读检索不清理过期暂候、不刷新快照，歧义不展示正文，显式查归档，移除即不可见',t=>{
  const {store,dir,file,publish,find}=fixture(t);
  const topic=publish(codex,'Alpha 插件');
  publish(codex,'Beta 插件');
  const db=new DatabaseSync(file);
  try {
    db.prepare('INSERT INTO retention_holds(connection,session,id,payload,expires) VALUES(?,?,?,?,?)')
      .run(loomConnection(codex).id,'test','old','{}',1);
    const before=db.prepare('PRAGMA data_version').get();
    const ambiguous=find(codex,'插件');
    assert.equal(ambiguous.status,'ambiguous');
    assert.equal(ambiguous.topics[0].cards,undefined);
    assert.equal(find(codex,'无关内容').status,'empty');
    assert.throws(()=>find(codex,'插件',{reader:dsh}),/参数/);
    assert.throws(()=>find(codex,'插件',{limit:4}),/参数/);
    assert.throws(()=>recall(file,dir+'2',codex,{query:'Alpha'}),/未连接/);
    assert.deepEqual(db.prepare('PRAGMA data_version').get(),before);
    assert.equal(existsSync(dir),false);
    store.editTopic(topic.id,dir,1,'archive');
    assert.equal(find(codex,'Alpha').status,'empty');
    assert.equal(find(codex,'Alpha',{archived:true}).topics[0].editable,false);
    store.removeTopic(topic.id,dir,2);
    assert.equal(find(codex,'Alpha',{archived:true}).status,'empty');
  } finally {db.close();}
});

test('命令行只读、敏感片段与长度限制、坏输入不回显、缺失数据库不创建', t=>{
  const {root,dir,publish}=fixture(t);
  publish(codex,'Alpha','password=secret1234 /Users/example/secret '+'长'.repeat(1500),[],6);
  const run = (input,home=root)=>spawnSync(process.execPath,['src/harness-connect.js','recall',codex,'-'],{
    input,encoding:'utf8',env:{...process.env,IDEALOOM_PRIVATE_DIR:home,IDEALOOM_DATA_DIR:dir}});
  const good=run('{"query":"Alpha"}');
  assert.equal(good.status,0,good.stderr);
  assert.doesNotMatch(good.stdout,/secret|Users|private prompt/);
  const {topics,truncated}=JSON.parse(good.stdout);
  assert.equal(truncated,true);
  assert.equal(topics[0].cards.length,4);
  assert.ok(topics[0].cards.map(c=>c.excerpt).join('').length<=2000);
  assert.doesNotMatch(run('private information').stderr,/private information/);
  const missing=join(root,'missing');
  assert.equal(run('{"query":"Alpha"}',missing).status,1);
  assert.equal(existsSync(missing),false);
});

test('隔离恢复重建关系、冻结与删除标记，拒绝覆盖、篡改及旧授权',t=>{
  const {root,file,dir,store,publish,grant}=fixture(t);
  const old=publish(codex,'旧决定');
  const next=publish(dsh,'新决定','新增证据',[{to:old.id,kind:'支持'}]);
  const gone=publish(codex,'待移除');
  store.editTopic(old.id,dir,1,'archive');
  store.removeTopic(gone.id,dir,1);
  grant(dsh,codex);
  store.remember(old.connection,'x','y','never backup raw');
  const out=join(root,'backup.json'), restored=join(root,'restored');
  assert.equal(backupGraph(file,dir,out).records,5);
  assert.throws(()=>backupGraph(file,dir,out),/EEXIST/);
  assert.doesNotMatch(readFileSync(out,'utf8'),/never backup raw|recall_grants/);
  assert.equal(restoreGraph(out,restored).verified,true);
  const read=id=>JSON.parse(readFileSync(join(restored,'graph','loom-'+id+'.json')));
  assert.equal(read(old.id).archived,true);
  assert.equal(read(old.id).revision,2);
  assert.equal(read(gone.id).topicRemoved,true);
  assert.deepEqual(read(next.id).links,next.links);
  assert.equal(read(old.connection).status,'disconnected');
  assert.throws(()=>restoreGraph(out,restored),/EEXIST/);
  writeFileSync(out,readFileSync(out,'utf8').replace('旧决定','已篡改'));
  assert.throws(()=>restoreGraph(out,join(root,'altered')),/摘要/);
});
