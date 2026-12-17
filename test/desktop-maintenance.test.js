import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {createHash, randomUUID} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {hostname, tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openCaptureStore} from '../src/viewer-capture-store.js';
import {shellWord} from '../src/codex-hooks.js';
import * as core from '../integrations/dsh-native/desktop-core.js';
import {maintain, effectiveVersions} from '../native/maintenance.mjs';
import {adapterInfo,fileReader,inspectVersions} from '../native/plugin-versions.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const root=fileURLToPath(new URL('..',import.meta.url));
const put=(file,value)=>{mkdirSync(dirname(file),{recursive:true});writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');};
const get=file=>JSON.parse(readFileSync(file));
const sum=path=>hash(readFileSync(path));
function fixture(t,id='codex') {
  const home=realpathSync(mkdtempSync(join(tmpdir(),'loom-maintenance-')));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const dir=join(home,'.idealoom'),file=join(dir,'capture.sqlite'),resources=join(home,'resources');
  const device=hash(JSON.stringify([hostname(),home])).slice(0,24);
  const key=hash(JSON.stringify(['loom',device,id])).slice(0,24);
  const view=join(home,'IdeaLoom');
  const store=openCaptureStore(file);
  store.attach({id:key,scope:'harness',format:'idealoom-canvas',version:1,harness:id,revision:0,canvas:null,project:'虚构'},view);
  store.publishGraph(key,[],undefined,{session:'chat',turn:'one',holds:[{id:'choice',clue:'选第二个',gap:'确认选项',
    cues:['第二个'],topicIds:[],evidence:[{turn:'one',session:'chat',from:'user',quote:'第二个先试'}]}]});
  store.close();
  const folder=join(resources,'marketplace/plugins/idealoom'),runtime=join(folder,'runtime');
  for(const n of [...core.coreFiles,'src/viewer-capture.js','src/viewer-plan.js','src/codex-plugin-runtime.js',
    'integrations/dsh-native/desktop-core.js']) cpSync(join(root,n),join(runtime,n));
  put(join(folder,'plugin.json'),{name:'idealoom',version:'0.1.9'});
  put(join(folder,'scripts/capture.mjs'),'// not run');
  put(join(folder,'hooks/hooks.json'),{});
  put(join(resources,'marketplace/.agents/plugins/marketplace.json'),{name:'idealoom-local',plugins:[{name:'idealoom',source:{path:'./plugins/idealoom'}}]});
  const build='b'.repeat(16);
  let installed,info,run,active='0.1.7',calls=0,fail=false;
  if(id==='codex'){
    const market=join(dir,'connect','a'.repeat(16),'marketplace');
    cpSync(join(resources,'marketplace'),market,{recursive:true});
    const plugin=join(market,'plugins/idealoom');
    put(join(plugin,'plugin.json'),{name:'idealoom',version:active});
    const cache=join(home,'.codex/plugins/cache/idealoom-local/idealoom');
    installed=join(cache,active);
    cpSync(plugin,installed,{recursive:true});
    const args=['@global',file,'/fake/codex','model','@plugin',installed,randomUUID()];
    put(join(dir,'codex-plugin.json'),{version:1,enabled:true,root:installed,args,argsHash:hash(JSON.stringify(args))});
    info=adapterInfo(id,fileReader(folder));
    run=(user,args)=>{
      assert.equal(user,home);
      if(args[0]==='marketplace') return {marketplaces:[{name:'idealoom-local',root:market,marketplaceSource:{sourceType:'local',source:market}}]};
      if(args[0]==='list') return {installed:[{pluginId:'idealoom@idealoom-local',enabled:true,version:active}]};
      assert.deepEqual(args,['add','idealoom@idealoom-local']);
      active=get(join(plugin,'plugin.json')).version;
      calls++;
      const path=join(cache,active);
      cpSync(plugin,path,{recursive:true});
      if(fail && calls===1) throw Error('CLI failure');
      return {version:active,installedPath:path};
    };
  } else if(id==='deepseek-harness') {
    const name='@local/idealoom-dsh-native';
    installed=join(home,'.dsh/profiles/desktop/node_modules',name);
    for(const n of ['index.js','snapshot.js','planner.js'])put(join(installed,n),'// placeholder');
    put(join(installed,'package.json'),{name,version:'1.0.10'});
    put(join(installed,'runtime/harness-connect.mjs'),'const files = '+JSON.stringify({
      'src/viewer-capture-store.js':'','integrations/dsh-native/snapshot.js':'','src/harness-connect.js':''})+';');
    put(join(resources,'idealoom-deepseek-plugin.tgz'),'verified fixture');
    info={...adapterInfo(id,fileReader(installed)),version:'1.0.11'};
  } else {
    const pkg=join(resources,id,'package');
    cpSync(runtime,pkg,{recursive:true});
    cpSync(join(root,'integrations',id),join(pkg,'integrations',id),{recursive:true});
    cpSync(join(root,'integrations',id,'package.json'),join(pkg,'package.json'));
    info=adapterInfo(id,fileReader(pkg));
    const rel='integrations/'+id+'/capture.js';
    installed=join(dir,'connect',id,sum(join(pkg,rel)).slice(0,16)+'-'+'a'.repeat(16));
    cpSync(pkg,installed,{recursive:true});
    const grok=id==='grok-build';
    const version=grok?'0.2.0':'0.1.0';
    put(join(installed,'package.json'),{name:info.name,version});
    const state={script:join(installed,rel),enabled:true,node:process.execPath,directory:view,
      activation:randomUUID(),surface:'desktop',delivery:grok?'plugin':'settings-hooks'};
    put(join(dir,id+'.json'),state);
    const command=[state.node,state.script,'hook',dir,state.activation].map(shellWord).join(' ');
    const cursor=join(home,'.cursor/plugins/local/idealoom');
    const meta={...get(join(pkg,'integrations',id,'plugin.json')),version};
    put(join(installed,'integrations',id,'plugin.json'),meta);
    if(grok) put(join(cursor,'.cursor-plugin/plugin.json'),meta);
    const handler={type:'command',command,timeout:10};
    const events=grok?['beforeSubmitPrompt','afterAgentResponse','stop']:['UserPromptSubmit','Stop','StopFailure'];
    const hooks=Object.fromEntries(events.map(e=>[e,grok?[handler]:[{hooks:[handler]},{hooks:[{command:'other'}]}]]));
    put(grok?join(cursor,'hooks/hooks.json'):join(home,'.claude/settings.json'),{hooks,version:1});
  }
  const files={};
  for(const f of readdirSync(resources,{recursive:true,withFileTypes:true}))if(f.isFile()){
    const path=join(f.parentPath,f.name);
    files[path.slice(resources.length+1)]=sum(path);
  }
  put(join(resources,'bundle.json'),{files,build});
  const index={[id]:{...info,core:core.coreDigest(fileReader(runtime))}};
  const params={home,id,resources,index,core,build:7,run};
  return {home,dir,file,key,installed,params,run:()=>maintain(params),fail:()=>{fail=true},calls:()=>calls,
    probe:()=>effectiveVersions(home,index,core,inspectVersions(home,index))[id]};
}

test('Codex idle migration retains activation, pending ideas, isolated core and forbids downgrades',async t=>{
  const f=fixture(t), state=join(f.dir,'codex-plugin.json'), original=get(state);
  assert.equal(f.run(),'updated');
  const active=get(state);
  assert.equal(active.args[6],original.args[6]);
  assert.equal(active.argsHash,hash(JSON.stringify(active.args)));
  assert.equal(f.probe().shared,true);
  assert.equal(f.run(),'ready');
  assert.equal(f.calls(),1);
  const loaded=await core.desktopCore(f.dir,'codex',active.root);
  assert.ok(loaded);
  const store=loaded.openCaptureStore(f.file);
  try {assert.equal(store.graph(f.key,undefined,'chat').holds.length,1);} finally {store.close();}
  assert.equal(await core.desktopCore(f.dir,'codex',original.root),undefined);
  assert.equal(maintain({...f.params,build:6}),'newer');
  const release=join(f.dir,'desktop-core-v1',loaded.digest);
  put(join(release,'integrations/dsh-native/planner.js'),'throw Error("untrusted")');
  assert.equal(await core.desktopCore(f.dir,'codex',active.root),undefined);
  assert.equal(f.run(),'manual');
});

test('A live prompt, queued answer and claimed job all postpone upgrade without clearing either turn',t=>{
  const f=fixture(t), store=openCaptureStore(f.file);
  try{
    store.remember(f.key,'session','two','prompt');
    assert.equal(f.run(),'busy');
    store.ready(f.key,'session','two','answer','');
    assert.equal(f.run(),'busy');
    store.claim(f.key,'claim');
    assert.equal(f.run(),'busy');
    assert.equal(f.calls(),0);
    const db=new DatabaseSync(f.file,{readOnly:true});
    assert.equal(db.prepare('SELECT prompt FROM turns WHERE completed=0').get().prompt,'prompt');
    db.close();
    store.finish(f.key,'claim',null);
    assert.equal(f.run(),'updated');
  }finally{store.close();}
});

test('CLI failure reinstalls the original source and leaves activation untouched',t=>{
  const f=fixture(t), file=join(f.dir,'codex-plugin.json'),before=sum(file);
  f.fail();
  assert.equal(f.run(),'failed');
  assert.equal(f.calls(),2);
  assert.equal(sum(file),before);
  assert.equal(get(join(f.dir,'connect','a'.repeat(16),'marketplace/plugins/idealoom/plugin.json')).version,'0.1.7');
  assert.equal(f.probe().status,'older');
});
test('Tampered runtime, disabled activation and disconnected receipt never trigger installation',t=>{
  const f=fixture(t);
  put(join(f.installed,'runtime/src/viewer-plan.js'),'modified');
  assert.equal(f.run(),'manual');
  const store=openCaptureStore(f.file);
  store.detach(f.key);store.close();
  assert.equal(f.run(),'inactive');
  put(join(f.dir,'codex-plugin.json'),{enabled:false});
  assert.equal(f.run(),'missing');
  assert.equal(f.calls(),0);
});
for(const id of ['claude-code','grok-build'])test(id+' upgrades only the managed native hooks',t=>{
  const f=fixture(t,id),state=join(f.dir,id+'.json'),old=get(state);
  assert.equal(f.run(),'updated');
  assert.equal(f.probe().shared,true);
  assert.equal(get(state).activation,old.activation);
  const hooks=id==='claude-code'?join(f.home,'.claude/settings.json'):join(f.home,'.cursor/plugins/local/idealoom/hooks/hooks.json');
  assert.ok(readFileSync(hooks,'utf8').includes(get(state).script));
  if(id==='claude-code')assert.equal(get(hooks).hooks.Stop[1].hooks[0].command,'other');
});
test('DeepSeek Desktop defers until idle and leaves the managed profile to its host',t=>{
  const f=fixture(t,'deepseek-harness'),file=join(f.dir,'dsh-native-status.json');
  const manifest=join(f.installed,'package.json'),before=sum(manifest);
  put(file,{pending:1,adapterVersion:'1.0.10'});
  assert.equal(f.run(),'busy');
  put(file,{pending:0,adapterVersion:'1.0.10'});
  assert.equal(f.run(),'host');
  assert.equal(sum(manifest),before);
  assert.equal(existsSync(join(f.dir,'desktop-core-v1')),false);
});

test('A new desktop planner switches cores without reinstalling Codex or changing its approval files',async t=>{
  const f=fixture(t);
  assert.equal(f.run(),'updated');
  const {resources,index}=f.params;
  const active=join(f.dir,'codex-plugin.json');
  const activation=sum(active),adapter=get(active).root;
  const first=await core.desktopCore(f.dir,'codex',adapter);
  const file='integrations/dsh-native/planner.js';
  const runtime=join(resources,'marketplace/plugins/idealoom/runtime');
  const planner=join(runtime,file);
  put(planner,readFileSync(planner,'utf8')+'\n// revised rule set');
  const manifest=join(resources,'bundle.json'), bundle=get(manifest);
  bundle.files['marketplace/plugins/idealoom/runtime/'+file]=sum(planner);
  put(manifest,bundle);
  index.codex.planner=sum(planner);
  index.codex.core=core.coreDigest(fileReader(runtime));
  assert.equal(f.probe().status,'different');
  assert.equal(maintain({...f.params,build:8}),'ready');
  assert.equal(f.probe().status,'current');
  const second=await core.desktopCore(f.dir,'codex',adapter);
  assert.notEqual(second.digest,first.digest);
  assert.equal(second.digest,index.codex.core);
  assert.equal(f.calls(),1);
  assert.equal(sum(active),activation);
  assert.ok(existsSync(first.connector));
});
test('A host that is running keeps its original desktop profile until normal quit',t=>{
  const f=fixture(t,'deepseek-harness');
  const pkg=join(f.installed,'package.json');
  const before=sum(pkg);
  assert.equal(maintain({...f.params,deepSeekRunning:true}),'quit');
  assert.equal(sum(pkg),before);
  assert.equal(existsSync(join(f.dir,'desktop-core-v1')),false);
});

test('Orphan prompts never block forever and a late Stop still pairs across an upgrade',t=>{
  const f=fixture(t), store=openCaptureStore(f.file),db=new DatabaseSync(f.file);
  try {
    store.remember(f.key,'old','slow','first');
    store.remember(f.key,'old','queued','second');
    store.ready(f.key,'old','queued','reply','');
    db.prepare('UPDATE turns SET updated=? WHERE completed=0').run(Date.now()-4_000_000);
    assert.equal(store.claim(f.key,'live').job.prompt,'second');
    assert.equal(f.run(),'busy');
    db.prepare('UPDATE turns SET lease=? WHERE completed=0').run(Date.now()-100);
    assert.equal(f.run(),'updated');
    assert.equal(store.claim(f.key,'retry').job.answer,'reply');
    store.finish(f.key,'retry',null);
    assert.ok(store.ready(f.key,'old','slow','late',''));
    const delayed=store.claim(f.key,'late').job;
    assert.equal(delayed.prompt,'first');
    assert.equal(delayed.answer,'late');
    assert.equal(store.ready(f.key,'old','slow','duplicate',''),false);
  } finally {db.close();store.close();}
});

test('Maintenance serializes installers without locking the capture writer and rechecks before switching',t=>{
  const f=fixture(t);
  const store=openCaptureStore(f.file);
  let tested=false;
  const result=maintain({...f.params,run:(...args)=>{
    if(!tested) {
      tested=true;
      assert.equal(f.run(),'busy');
      store.remember(f.key,'during','new','arrived during inspection');
    }
    return f.params.run(...args);
  }});
  store.close();
  assert.equal(result,'busy');
  assert.equal(f.calls(),0);
});

test('ABI-compatible adapter stays installed across a package bump and refuses a core downgrade',t=>{
  const f=fixture(t);
  assert.equal(f.run(),'updated');
  const entry=f.params.index.codex;
  Object.assign(entry,{version:'0.1.10',minimumAdapter:'0.1.9',abi:1,coreVersion:'1.1.0'});
  assert.equal(f.probe().status,'current');
  assert.equal(f.probe().shared,undefined);
  assert.equal(maintain({...f.params,build:8}),'ready');
  assert.equal(f.probe().shared,true);
  assert.equal(f.calls(),1);
  entry.coreVersion='1.0.0';
  assert.equal(maintain({...f.params,build:9}),'newer');
  entry.capture='changed';
  assert.equal(f.probe().status,'older');
});

test('An explicit disconnect stays disconnected and is no longer eligible for enrollment',t=>{
  const f=fixture(t),store=openCaptureStore(f.file);
  try {
    assert.equal(f.probe().active,true);
    store.removeConnection(f.key,join(f.home,'IdeaLoom'));
    assert.equal(f.probe().active,false);
    assert.equal(f.run(),'inactive');
    assert.equal(f.calls(),0);
    assert.equal(store.graph(f.key).snapshot.status,'disconnected');
  } finally { store.close(); }
});

test('Disabled Claude hooks and user-edited commands are never re-enabled or replaced',t=>{
  const f=fixture(t,'claude-code'),config=join(f.home,'.claude/settings.json');
  const settings=get(config);
  settings.disableAllHooks=true;
  put(config,settings);
  assert.equal(f.run(),'manual');
  assert.deepEqual(get(config),settings);
  settings.disableAllHooks=false;
  settings.hooks.Stop[0].hooks[0].command+=' --custom';
  put(config,settings);
  assert.equal(f.run(),'manual');
  assert.deepEqual(get(config),settings);
});
