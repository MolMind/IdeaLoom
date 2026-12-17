import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRetention } from '../integrations/dsh-native/planner.js';
import { openCaptureStore, suggestionSettings } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';
import { changeGrant, recall } from '../src/recall.js';
import { backupGraph, restoreGraph } from '../src/graph-backup.js';
import { foldedSuggestion, validateSnapshot } from '../public/snapshot.js';
import { arrangeReadingGraph } from '../resources/canvas-reading-layout.js';

const codex = 'codex', deepseek = 'deepseek-harness';
const title = '蓝杉展览';
const card = (turn,id,quote) => ({id,title:id==='goal' ? '减少排队' : '预约分流',type:'方案',detail:quote,
  position:{x:0,y:0},confirmation:'suggested',source:{session:'chat',turn,from:'user',quote},evidence:[]});
const patch = (nodes,id=null,name=title) => ({id,title:id ? '' : name,summary:id ? '' : '排队控制在十分钟内',
  nodes,reason:'新发现',removeNodes:[],moves:[],addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[]});
const proposal = {topic:title,anchor:'goal',level:'explore',title:'现场发放回场号',reason:'临时访客无法预约',
  trial:'记录过号人数',basis:[]};
const extra = {...proposal,anchor:'slot',level:'supplement',title:'记录超时比例',trial:'比较高峰与平峰的超时人数'};
const creative = {...proposal,level:'create',title:'等候期间体验市集',trial:'观察回场率',basis:[{topic:title,node:'slot'}]};
const newTopic = () => ({topics:[patch([card('t1','goal','排队太长'),card('t1','slot','先试预约')])],suggestions:[proposal,extra]});
const first = '蓝杉展览排队太长，先试预约。';

function fixture(t,host=codex) {
  const root = mkdtempSync(join(tmpdir(),'idealoom-ideas-'));
  const dir = join(root,'display'), file = join(root,'capture.sqlite');
  const store = openCaptureStore(file);
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  for (const name of [codex,deepseek]) {
    const {id} = store.attach(loomConnection(name),dir).snapshot;
    store.remember(id,'setup','initial','setup');
    store.ready(id,'setup','initial','ready','fixture');
    store.claim(id,'test');
    store.publishGraph(id,[],'test');
  }
  const id = loomConnection(host).id;
  const read = key => store.graph(id,key).snapshot;
  async function plan(turn,prompt,delta,session='chat') {
    const graph = store.graph(id,undefined,session);
    return planRetention((schema,prompt,input)=>({topics:[],holds:[],clearHolds:[],overviewLinks:[],
      ...(typeof delta === 'function' ? delta(input,schema,prompt) : delta)}),graph,read,
    {session,turn,prompt,answer:'收到'});
  }
  const publish = batch => store.publishGraph(id,batch.topics,undefined,batch).topics;
  const run = async (...args) => publish(await plan(...args));
  return {store,root,file,dir,id,read,plan,publish,run};
}

for (const host of [codex,deepseek]) test(host+' · 生成、跨会话讨论、关闭生成后采纳、否决、回顾与备份',async t=>{
  const {root,store,dir,file,plan,publish,run} = fixture(t,host);
  const initial = await plan('t1', first, (_,schema,instructions)=>{
    assert.deepEqual(schema.properties.suggestions.items.properties.level.enum,['supplement','explore','create']);
    assert.match(instructions,/发散创造/);
    return newTopic();
  });
  const [a] = publish(initial);
  const [one,two] = a.suggestions;
  assert.equal(a.canvas.nodes.length,2);
  assert.deepEqual(a.canvas.relations,[]);
  assert.equal(a.canvas.summary,'排队控制在十分钟内');
  assert.equal(one.harness,host);
  assert.equal(one.trigger.quote,'排队太长');
  assert.equal(two.anchor,'slot');
  assert.equal(foldedSuggestion(one,Date.parse(one.createdAt)+31*86_400_000),true);
  assert.deepEqual(publish(initial),[a]);
  const found = recall(file,dir,host,{query:'蓝杉展览 回场号'});
  assert.equal(found.topics[0].cards[0].suggestion.status,'pending');
  assert.doesNotMatch(JSON.stringify(found),/trigger|source|evidence|session/);
  const update = (action,quote,s=one)=>({topic:a.id,id:s.id,action,quote});
  const ask = '蓝杉展览的现场发放回场号怎么做？';
  const [b] = await run('t2',ask, input=>{
    assert.equal(input.candidates[0].suggestions.length,2);
    return {suggestionUpdates:[update('discuss',ask)]};
  },'newChat');
  assert.equal(b.suggestions[0].status,'discussing');
  assert.deepEqual(b.canvas,a.canvas);
  suggestionSettings(file,dir,{enabled:false,version:0});
  const agree='蓝杉展览就采纳现场发放回场号，周六试一次。';
  const [c] = await run('t3',agree,(_,schema)=>{
    assert.ok(schema.properties.suggestionUpdates);
    assert.equal(schema.properties.suggestions,undefined);
    return {suggestionUpdates:[update('adopt',agree)]};
  });
  assert.equal(c.suggestions[0].status,'adopted');
  const adopted = c.canvas.nodes.find(n=>n.id===one.id);
  assert.equal(adopted.source.quote,agree);
  assert.equal(adopted.confirmation,'confirmed');
  assert.match(adopted.detail,/待验证/);
  assert.equal(c.canvas.relations[0].from,one.anchor);
  const no = '放弃记录超时比例，样本太小。';
  const [d] = await run('t4',no,{suggestionUpdates:[update('dismiss',no,two)]});
  assert.equal(d.suggestions[1].response.quote,no);
  assert.ok(foldedSuggestion(d.suggestions[1]));
  assert.ok(!recall(file,dir,host,{query:title}).topics[0].cards.some(c=>c.suggestion));
  store.flush();
  const copy=join(root,'backup.json'),dest=join(root,'restore');
  backupGraph(file,dir,copy);
  assert.ok(restoreGraph(copy,dest).verified);
  const restored=JSON.parse(readFileSync(join(dest,'graph','loom-'+a.id+'.json')));
  assert.deepEqual(restored.suggestions,d.suggestions);
  assert.equal(suggestionSettings(join(dest,'private','capture.sqlite'),join(dest,'graph')).enabled,false);
});

test('图谱开关按目录隔离，同一图谱两个宿主共享，飞行中关停再打开只保留常规知识',async t=>{
  const {file,dir,store,plan,publish,run}=fixture(t);
  const batch=await plan('t1',first,newTopic());
  suggestionSettings(file,dir,{enabled:false,version:0});
  assert.equal(store.graph(loomConnection(deepseek).id,undefined,'s').suggestionSettings.enabled,false);
  assert.equal(suggestionSettings(file,join(dir,'other')).enabled,true);
  suggestionSettings(file,dir,{enabled:true,version:1});
  const [a]=publish(batch);
  assert.equal(a.suggestions,undefined);
  assert.equal(a.canvas.nodes.length,2);
  suggestionSettings(file,dir,{enabled:false,version:2});
  const [b]=await run('t2','蓝杉展览有临时来客',(_,schema,instructions)=>{
    assert.ok(!schema.properties.suggestions);
    assert.doesNotMatch(instructions,/发散创造/);
    return {topics:[patch([card('t2','goal','有临时来客')],a.id)],suggestions:[{...proposal,topic:a.id}]};
  });
  assert.equal(b.suggestions,undefined);
  assert.equal(b.canvas.nodes[0].detail,'有临时来客');
});

test('发散需要两个正式依据，整轮最多两个独立落点，错误建议不影响正常卡片',async t=>{
  const {run}=fixture(t);
  const [a]=await run('t1',first,{...newTopic(),suggestions:[null,{...proposal,extra:'x'},
    {...creative,basis:[]},{...proposal,anchor:'missing'},creative,proposal,extra]});
  assert.deepEqual(a.suggestions.map(s=>s.level),['create','supplement']);
  const [s]=a.suggestions;
  assert.deepEqual(s.basis.map(r=>r.node),['goal','slot']);
  assert.throws(()=>validateSnapshot({...a,suggestions:[{...s,basis:s.basis.slice(1)}]}));
  const [b]=await run('t2','蓝杉展览有新变化',{topics:[patch([card('t2','goal','有新变化')],a.id)],
    suggestions:[{...proposal,topic:a.id,title:s.title+'！'},{...proposal,topic:a.id,anchor:s.id}]});
  assert.equal(b.suggestions.length,2);
  const empty=await run('t3','蓝杉展览复述',{suggestions:[{...proposal,topic:a.id}]});
  assert.deepEqual(empty,[]);
  assert.deepEqual(await run('t4','继续', {suggestionUpdates:[{topic:a.id,id:s.id,action:'adopt',quote:'采纳'}]}),[]);
  for (const [index,quote] of ['就按这个来。','怎么做？','暂时不采纳等候期间体验市集'].entries())
    assert.deepEqual(await run('q'+index,quote,{suggestionUpdates:[{topic:a.id,id:s.id,action:'adopt',quote}]}),[]);
});

test('跨宿主发散仅借鉴授权的真实卡，限定主题与撤销即时生效，来源不被改写',async t=>{
  const {file,dir,store,read,plan,publish}=fixture(t);
  const source=store.publishGraph(loomConnection(deepseek).id,[{id:null,baseRevision:0,canvas:{
    title:'市集活动',summary:'等候期间提供短体验',nodes:[card('source','market','短体验')],relations:[]}}]).topics[0];
  const link={...creative,basis:[{topic:source.id,node:'market'}]};
  const delta={...newTopic(),suggestions:[link]};
  const prompt=first+'能否借鉴市集活动？';
  assert.equal((await plan('t1',prompt,delta)).topics[0].proposals,undefined);
  changeGrant(file,dir,codex,deepseek,true);
  assert.equal((await plan('t1','仅限主题「蓝杉展览」'+prompt,delta)).topics[0].proposals,undefined);
  const planned=await plan('t1',prompt,delta);
  assert.ok(planned.topics[0].proposals);
  changeGrant(file,dir,codex,deepseek,false);
  const [a]=publish(planned);
  assert.equal(a.suggestions,undefined);
  changeGrant(file,dir,codex,deepseek,true);
  const [b]=publish(await plan('t2','蓝杉展览和市集活动同时开放',{topics:[patch([card('t2','goal','同时开放')],a.id)],
    suggestions:[{...link,topic:a.id}]}));
  assert.equal(b.suggestions[0].basis[1].topic,source.id);
  assert.deepEqual(read(source.id),source);
  store.editTopic(a.id,dir,b.revision,'archive');
  assert.equal((await plan('t3','继续讨论蓝杉展览',input=>{
    assert.ok(!input.candidates.some(c=>c.id===a.id));
    return {suggestionUpdates:[{topic:a.id,id:b.suggestions[0].id,action:'adopt',quote:'继续'}]};
  })).topics.length,0);
  assert.equal(read(a.id).suggestions[0].status,'pending');
});

test('侧枝不影响阅读主线和手动位置，单卡和纯辅助图也不例外',()=>{
  for(const type of ['方案','证据']) {
    const node={id:'root',type,position:{x:430,y:127}};
    const opts={pinnedIds:new Set(['root'])};
    const base=arrangeReadingGraph([node],[],new Map(),opts);
    const link={id:'a',from:'root',to:'branch',kind:'发散创造',suggestion:true};
    const graph=arrangeReadingGraph([node,{id:'branch',suggestion:{anchor:'root'}}],[link],new Map(),opts);
    assert.deepEqual(graph.groups[0].spineIds,base.groups[0].spineIds);
    assert.deepEqual(graph.positions.get('root'),node.position);
    assert.equal(graph.nodeMeta.get('branch').role,'auxiliary');
    assert.equal(graph.edgeMeta.get(link).kind,'auxiliary');
    assert.equal(graph.positions.get('branch').x,node.position.x);
  }
});
