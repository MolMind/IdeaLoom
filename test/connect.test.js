import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { connectLinks } from '../resources/connect.js';
import { harnessCatalog } from '../resources/harness-catalog.js';
import { connect } from '../connect/runner.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
function fixture(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()),'idealoom-native-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const resources=join(home,'resources'), apps=join(home,'Applications');
  function put(path,value) {
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof value==='string'?value:JSON.stringify(value));
  }
  const cli=join(apps,'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
  put(cli,''); put(join(apps,'DeepSeek Harness.app/Contents/Info.plist'),'');
  const {adapters}=harnessCatalog;
  const [deepseek,codex]=['deepseek-harness','codex'].map(id=>adapters.find(a=>a.id===id));
  const files={};
  for(const name of [deepseek.artifact,'open-viewer.mjs','harness-connect.mjs',
    'marketplace/plugins/idealoom/hooks/hooks.json','marketplace/plugins/idealoom/scripts/capture.mjs']) {
    put(join(resources,name),name);
    files[name]=hash(name);
  }
  put(join(resources,'bundle.json'),{adapters,files,build:'test'});
  const root=join(home,'.codex/plugins/cache/idealoom-local/idealoom',codex.packageVersion);
  const commands=[];
  let source,plugin;
  const options={home,resources,apps,machine:'test',execute(file,args){
    if(file==='/usr/libexec/PlistBuddy') return options.version ?? '0.3.0-rc.1';
    if(file===process.execPath) {
      commands.push(args.slice(1));
      return JSON.stringify({viewerUrl:options.url ?? 'http://127.0.0.1:4185/'});
    }
    assert.equal(file,cli);
    assert.equal(args.at(-1),'--json');
    if(args[1]==='marketplace' && args[2]==='list') return JSON.stringify({marketplaces:source?[source]:[]});
    if(args[1]==='list') return JSON.stringify({installed:plugin?[{...plugin,version:options.installedVersion ?? plugin.version}]:[]});
    commands.push(args.slice(1,3));
    if(args[1]==='marketplace') { source={name:'idealoom-local',root:args[3]}; return '{}'; }
    assert.equal(args[1],'add');
    cpSync(join(source.root,'plugins/idealoom'),root,{recursive:true});
    plugin={version:codex.packageVersion,pluginId:args[2],enabled:true,installedPath:root};
    return JSON.stringify(plugin);
  }};
  return {run:action=>connect(action,options),options,home,root,commands,put,deepseek};
}

test('Connect exposes only the fixed host URLs',()=>{
  assert.deepEqual(connectLinks,{
    codex:'idealoom-desktop://connect/codex',
    'claude-code':'idealoom-desktop://connect/claude-code',
    'deepseek-harness':'idealoom-desktop://connect/deepseek',
    'grok-build':'idealoom-desktop://connect/grok-build',
  });
  assert.throws(()=>connect('codex?command=bad'),/未知客户端/);
});

test('Codex first install uses bundled files, then reopens without enable or trust writes',t=>{
  const {run,commands,home,root,put}=fixture(t);
  assert.equal(run('codex-inspect').installed,false);
  assert.deepEqual(run('codex-reopen'),{needsConsent:true});
  assert.equal(commands.length,0);
  assert.equal(run('codex').url,'http://127.0.0.1:4185/');
  assert.deepEqual(commands,[['marketplace','add'],['add','idealoom@idealoom-local'],['enable']]);
  put(join(home,'.idealoom/codex-plugin.json'),{root,enabled:true});
  assert.throws(()=>run('codex'),/避免重置/);
  const device=hash(JSON.stringify(['test',home])).slice(0,24);
  const key=hash(JSON.stringify(['loom',device,'codex'])).slice(0,24);
  put(join(home,'IdeaLoom','loom-'+key+'.json'),{status:'configured'});
  assert.equal(run('codex-reopen').reused,true);
  assert.deepEqual(commands.slice(3),[[]]);
  put(join(root,'hooks/hooks.json'),'changed');
  assert.throws(()=>run('codex'),/不一致/);
});

test('Codex stops before installation on legacy capture or damaged archive',t=>{
  const {run,home,put,options,commands}=fixture(t);
  put(join(home,'.codex/hooks.json'),{command:'node viewer-capture.js'});
  assert.throws(()=>run('codex'),/旧版/);
  put(join(home,'.codex/hooks.json'),{});
  put(join(options.resources,'marketplace/plugins/idealoom/scripts/capture.mjs'),'tampered');
  assert.throws(()=>run('codex'),/不一致/);
  assert.equal(commands.length,0);
});

test('DeepSeek requires a compatible host and active matching plugin before attach',t=>{
  const {run,home,commands,put,options,deepseek}=fixture(t);
  options.version='0.3.0';
  assert.throws(()=>run('deepseek'),/未适配/);
  options.version='0.3.0-rc.2';
  assert.equal(run('deepseek').loaded,false);
  const request=run('deepseek-reopen');
  assert.ok(request.prompt.includes(request.package));
  assert.ok(request.prompt.includes(hash(deepseek.artifact)));
  assert.match(request.prompt,/plugin_manager.*[\s\S]*install_bundle/);
  assert.deepEqual(commands,[]);
  const status={harness:deepseek.id,adapterVersion:deepseek.packageVersion,pid:process.pid,installedAt:'2026-12-14T12:00:00Z'};
  const write=fields=>put(join(home,'.idealoom/dsh-native-status.json'),{...status,...fields});
  for(const fields of [{stage:'stopped'},{stage:'listening-unverified',pid:0},{stage:'processing',pending:1}]){
    write(fields);
    assert.throws(()=>run('deepseek-finish'),/启动记录|正在整理/);
  }
  assert.equal(commands.length,0);
  write({stage:'listening-unverified'});
  assert.equal(run('deepseek').loaded,true);
  assert.equal(run('deepseek-finish').url,'http://127.0.0.1:4185/');
  assert.deepEqual(commands,[['deepseek',status.installedAt,String(status.pid),'']]);
  options.url='http://127.0.0.1:4173/';
  assert.throws(()=>run('deepseek-finish'),/图谱未启动/);
  options.url='http://127.0.0.1:4185/';
  assert.equal(run('deepseek-finish').url,options.url);
  options.url='https://example.org/';
  assert.throws(()=>run('deepseek-finish'),/图谱未启动/);
});

test('Codex removed receipt requires a fresh matching local click and never re-runs enable',t=>{
  const {run,commands,home,root,put}=fixture(t);
  run('codex');
  const args=['@global',join(home,'.idealoom/capture.sqlite'),'codex','','@plugin',root,'a'.repeat(36)];
  const activation=hash(JSON.stringify(args));
  put(join(home,'.idealoom/codex-plugin.json'),{version:1,root,enabled:true,args,argsHash:activation});
  const device=hash(JSON.stringify(['test',home])).slice(0,24);
  const id=hash(JSON.stringify(['loom',device,'codex'])).slice(0,24);
  const updatedAt=new Date(Date.now()-60000).toISOString();
  put(join(home,'IdeaLoom','loom-'+id+'.json'),{id,harness:'codex',scope:'harness',saveMode:'automatic',
    status:'disconnected',removed:true,updatedAt});
  const click=join(home,'.idealoom/codex-connect-click.json');
  for(const marker of [{activation,time:Date.now()-31000},{activation:'other',time:Date.now()}]){
    put(click,marker);
    assert.deepEqual(run('codex-reopen'),{needsConsent:true});
  }
  put(click,{activation,time:Date.now()});
  assert.equal(run('codex-reopen').resumed,true);
  assert.deepEqual(commands.slice(3),[['resume',updatedAt,activation]]);
  assert.deepEqual(run('codex-reopen'),{needsConsent:true});
  put(join(root,'hooks/hooks.json'),'tampered');
  assert.throws(()=>run('codex-reopen'),/不一致/);
});

test('DeepSeek reuses a running matching plugin and requires consent after removal without a click',t=>{
  const {run,commands,home,put,deepseek}=fixture(t);
  const device=hash(JSON.stringify(['test',home])).slice(0,24);
  const id=hash(JSON.stringify(['loom',device,deepseek.id])).slice(0,24);
  const file=join(home,'IdeaLoom','loom-'+id+'.json');
  const installedAt=new Date(Date.now()-20000).toISOString();
  const updatedAt=new Date(Date.now()-10000).toISOString();
  const state={harness:deepseek.id,adapterVersion:deepseek.packageVersion,installedAt,pid:process.pid,stage:'listening-unverified'};
  put(join(home,'.idealoom/dsh-native-status.json'),state);
  put(file,{id,scope:'harness',harness:deepseek.id,status:'connected',saveMode:'automatic'});
  assert.equal(run('deepseek-reopen').reused,true);
  put(file,{id,scope:'harness',harness:deepseek.id,status:'disconnected',removed:true,updatedAt,saveMode:'automatic'});
  assert.deepEqual(run('deepseek-reopen'),{needsConsent:true});
  put(join(home,'.idealoom/deepseek-connect-click.json'),{time:Date.now(),activation:installedAt});
  assert.equal(run('deepseek-reopen').url,'http://127.0.0.1:4185/');
  assert.deepEqual(commands,[[],['deepseek',installedAt,String(process.pid),updatedAt]]);
  put(join(home,'.idealoom/dsh-native-status.json'),{...state,stage:'stopped'});
  assert.equal(run('deepseek-reopen').loaded,false);
});

test('Grok Build only installs a verified bundled desktop plugin after native consent', t => {
  const {run, commands, home, put, options} = fixture(t);
  assert.throws(() => run('grok-build-reopen'), /桌面端/);
  put(join(options.apps, 'Cursor.app/Contents/Info.plist'), '');
  const {adapters} = harnessCatalog;
  const {packageName:name,packageVersion:version} = adapters.find(a=>a.id==='grok-build');
  const files = {};
  for (const [file, bytes] of [['package.json', JSON.stringify({name,version})],['integrations/grok-build/capture.js','checked'],
    ['integrations/grok-build/plugin.js','plugin'],['integrations/grok-build/plugin.json','{}']]) {
    const path = 'grok-build/package/'+file;
    put(join(options.resources,path),bytes);
    files[path]=hash(bytes);
  }
  put(join(options.resources,'bundle.json'),{adapters,files,build:'test'});
  assert.equal(run('grok-build-inspect').installed,false);
  assert.deepEqual(run('grok-build-reopen'),{needsConsent:true});
  assert.deepEqual(commands,[]);
  assert.equal(run('grok-build').url,'http://127.0.0.1:4185/');
  assert.deepEqual(commands,[['enable','desktop']]);
  // Staging files alone does not mean the plugin was installed.
  assert.equal(run('grok-build-inspect').installed,false);
  const old=join(home,'.idealoom/connect/grok-build/0123456789abcdef-0123456789abcdef/integrations/grok-build/capture.js');
  put(join(home,'.idealoom/grok-build.json'),{enabled:true,surface:'desktop',directory:join(home,'IdeaLoom'),script:old});
  assert.deepEqual(run('grok-build-reopen'),{needsConsent:true,migrate:true});
  assert.throws(()=>run('grok-build'),/状态已变化/);
  assert.equal(commands.length,1);
  assert.equal(run('grok-build-migrate').url,'http://127.0.0.1:4185/');
  assert.deepEqual(commands.at(-1),['enable','desktop','--migrate']);
  put(join(home,'.idealoom/grok-build.json'),{enabled:true,surface:'tui'});
  assert.throws(()=>run('grok-build-reopen'),/避免重复/);
  put(join(options.resources,'grok-build/package/integrations/grok-build/capture.js'),'modified');
  assert.throws(()=>run('grok-build'),/不一致/);
  assert.equal(commands.length,2);
});

test('DeepSeek stages only the verified desktop bundle, rechecks contents and refuses duplicate installs', t=>{
  const {home,run,put,deepseek,options}=fixture(t);
  options.version='0.3.0-rc.2';
  const profile=join(home,'.dsh/profiles/desktop/package.json');
  const base={name:'dsh-profile-desktop',dsh:{profile:{bundles:[]}}};
  const saved=join(home,'.idealoom/connect/deepseek-archives',hash(deepseek.artifact)+'.tgz');
  assert.deepEqual(run('deepseek-stage'),{fallback:true,package:saved});
  put(profile,base);
  const original=options.execute;
  let pkg={name:deepseek.packageName,version:deepseek.packageVersion,
    engines:{dsh:deepseek.compatibility.dsh},dsh:{bundle:{patch:'./cordis.patch.yml'}}};
  options.execute=(file,args)=>{
    if(file!=='/usr/bin/tar')return original(file,args);
    assert.deepEqual(args.slice(0,3),['-xzf',join(options.resources,deepseek.artifact),'-C']);
    put(join(args[3],'package/package.json'),pkg);
    put(join(args[3],'package/index.js'),'export {}');
  };
  const staged=run('deepseek-stage');
  assert.equal(staged.name,deepseek.packageName);
  assert.equal(staged.package,saved);
  put(saved,'unexpected');
  assert.throws(()=>run('deepseek-stage'),/安装包已变化/);
  put(saved,deepseek.artifact);
  assert.equal(staged.folder,join(home,'.idealoom/connect/deepseek',hash(deepseek.artifact)));
  assert.deepEqual(run('deepseek-stage'),staged);
  put(join(staged.folder,'index.js'),'changed');
  assert.throws(()=>run('deepseek-stage'),/目录已变化/);
  pkg={...pkg,name:'unexpected'};
  assert.throws(()=>run('deepseek-stage'),/包信息不匹配/);
  put(profile,{...base,dependencies:{[deepseek.packageName]:'link:older'}});
  assert.throws(()=>run('deepseek-stage'),/已安装/);
  put(join(options.resources,deepseek.artifact),'damaged archive');
  assert.throws(()=>run('deepseek-stage'),/文件不一致/);
});

test('Codex 0.1.7 活跃用户可保留连接，更新提示不会执行旧缓存、清空队列或恢复钩子', t=>{
  const {run,options,home,root,commands,put}=fixture(t);
  run('codex');
  const prior=join(dirname(root),'0.1.7');
  cpSync(root,prior,{recursive:true});
  options.installedVersion='0.1.7';
  const device=hash(JSON.stringify(['test',home])).slice(0,24);
  const id=hash(JSON.stringify(['loom',device,'codex'])).slice(0,24);
  const file=join(home,'IdeaLoom','loom-'+id+'.json');
  put(join(home,'.idealoom/codex-plugin.json'),{enabled:true,root:prior});
  put(file,{id,harness:'codex',scope:'harness',status:'connected',saveMode:'automatic'});
  commands.length=0;
  assert.equal(run('codex-reopen').reused,true);
  assert.equal(run('codex-inspect').enabled,true);
  assert.throws(()=>run('codex-restore'),/用量与连接/);
  put(file,{id,harness:'codex',scope:'harness',status:'disconnected',saveMode:'automatic'});
  assert.throws(()=>run('codex'),/用量与连接/);
  assert.deepEqual(commands,[[]]);
  const stamp=new Date().toISOString();
  put(file,{id,harness:'codex',scope:'harness',status:'disconnected',saveMode:'automatic',removed:true,updatedAt:stamp});
  assert.equal(run('codex-reopen').needsConsent,true);
  assert.throws(()=>run('codex'),/授权记录/);
  const args=['@global',join(home,'.idealoom/capture.sqlite'),'codex','','@plugin',prior,'a'.repeat(36)];
  const argsHash=hash(JSON.stringify(args));
  put(join(home,'.idealoom/codex-plugin.json'),{version:1,args,argsHash,enabled:true,root:prior});
  assert.equal(run('codex').resumed,true);
  assert.deepEqual(commands.at(-1),['resume',stamp,argsHash]);
});
