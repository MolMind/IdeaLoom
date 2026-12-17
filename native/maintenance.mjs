// Invoked only by the desktop publisher. No HTTP endpoint accepts update
// requests. Never execute an installer, hook, or worker from an old package.
import {createHash, randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, readdirSync, lstatSync,
  renameSync, mkdtempSync, rmSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {hostname} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {adapterInfo, compareAdapter, compareVersion, fileReader, location} from './plugin-versions.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const json = file => JSON.parse(read(file));
const bytes = value => JSON.stringify(value,null,2)+'\n';
const stop = (state='manual') => { throw Object.assign(Error(state),{state}); };
const check = condition => { if (!condition) stop(); };
const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const codexName = 'idealoom@idealoom-local';
const invoke = (home,args) => JSON.parse(execFileSync(cli,['plugin',...args,'--json'],{
  cwd:home, timeout:10000, encoding:'utf8', stdio:['ignore','pipe','pipe'],
  env:{HOME:home,CODEX_HOME:join(home,'.codex'),PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'}
}));

function read(file) {
  const s=lstatSync(file);
  check(s.isFile() && realpathSync(file)===file && s.size<8_000_000);
  return readFileSync(file,'utf8');
}
function folder(path) {
  mkdirSync(path,{recursive:true,mode:0o700});
  check(realpathSync(path)===path && lstatSync(path).uid===process.getuid());
  return path;
}
function replace(path,before,after) {
  const temp=path+'.'+randomUUID();
  try {
    writeFileSync(temp,after,{flag:'wx',mode:0o600});
    check(before===undefined ? !lstatSync(path,{throwIfNoEntry:false}) : read(path)===before);
    renameSync(temp,path);
  } finally { rmSync(temp,{force:true}); }
}
function paths(root) {
  check(realpathSync(root)===root);
  return readdirSync(root,{recursive:true}).filter(name=>{
    const f=lstatSync(join(root,name));
    check(f.isDirectory() || f.isFile());
    return f.isFile();
  }).sort();
}
function verify(root,files) {
  const names=Object.keys(files).sort();
  check(names.length && JSON.stringify(paths(root))===JSON.stringify(names));
  const reader=fileReader(root);
  for(const name of names) check(hash(reader(name))===files[name]);
}
function stage(parent,target,files,reader) {
  const tmp=mkdtempSync(join(folder(parent),'.stage-'));
  try {
    for(const [name,sum] of Object.entries(files)) {
      check(name.split('/').every(p=>p && p!=='.' && p!=='..'));
      const data=reader(name);
      check(hash(data)===sum);
      const file=join(tmp,name);
      mkdirSync(dirname(file),{recursive:true,mode:0o700});
      writeFileSync(file,data,{flag:'wx',mode:0o600});
    }
    if(!existsSync(target)) renameSync(tmp,target);
    verify(target,files);
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
function section(bundle,prefix) {
  return Object.fromEntries(Object.entries(bundle.files).filter(([key])=>key.startsWith(prefix))
    .map(([key,sum])=>[key.slice(prefix.length),sum]));
}

// Content-addressed releases are reusable by all four hosts. Old releases
// stay readable until all running model calls referencing them have ended.
function prepareCore({home,resources,dir,bundle,core,build,id,index}) {
  const {abi=1,coreVersion='1.0.0'}=index[id];
  check(abi===1 && /^\d+\.\d+\.\d+$/.test(coreVersion));
  const prefix='marketplace/plugins/idealoom/runtime/';
  const reader=fileReader(join(resources,prefix));
  const files=Object.fromEntries(core.coreFiles.map(name=>[name,bundle.files[prefix+name]]));
  const digest=core.coreDigest(reader);
  const parent=folder(join(dir,'desktop-core-v1'));
  const release=join(parent,digest);
  const pointer=join(parent,id+'.json');
  const before=existsSync(pointer)?read(pointer):undefined;
  if(before) {
    const last=JSON.parse(before);
    if(last.build>build || compareVersion(last.coreVersion??'0.0.0',coreVersion)>0) stop('newer');
  }
  if(!existsSync(release)) stage(parent,release,files,reader);
  else verify(release,files);
  return adapter=>{
    checkConnection({home,id,dir},false);
    const value=bytes({abi,coreVersion,digest,adapter,build});
    if(before!==value) replace(pointer,before,value);
    try { check(core.selectedRelease(dir,id,adapter)?.digest===digest); }
    catch(error) {
      if (before!==undefined) replace(pointer,value,before);
      else if(read(pointer)===value) rmSync(pointer);
      throw error;
    }
  };
}

// The app and the login agent can wake together. Serialize them independently
// of capture.sqlite so a slow host CLI never takes the writer slot from a hook.
export function maintenanceLock(dir) {
  const file=join(folder(dir),'desktop-maintenance.sqlite');
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(stat) check(stat.isFile() && stat.uid===process.getuid() && realpathSync(file)===file);
  const lock=new DatabaseSync(file,{timeout:150});
  try { lock.exec('BEGIN IMMEDIATE'); return lock; }
  catch(e) { lock.close(); throw e; }
}

function checkConnection({home,id,dir},checkQueue=true) {
  check(realpathSync(dir)===dir);
  const device=hash(JSON.stringify([hostname(),home])).slice(0,24);
  const key=hash(JSON.stringify(['loom',device,id])).slice(0,24);
  const file=join(dir,'capture.sqlite');
  if(!existsSync(file)) stop('inactive');
  check(realpathSync(file)===file);
  const db=new DatabaseSync(file,{readOnly:true,timeout:300});
  try {
    db.exec('BEGIN');
    const row=db.prepare('SELECT directory,snapshot FROM projects WHERE id=?').get(key);
    const record=row && JSON.parse(row.snapshot);
    if(!record || record.id!==key || record.harness!==id || record.scope!=='harness' ||
       row.directory!==join(home,'IdeaLoom') || record.saveMode!=='automatic' ||
       record.removed || !['configured','capturing','captured','connected','organize_failed','error'].includes(record.status)) stop('inactive');
    // Stop may never arrive (cancelled session or host crash). Do not
    // complete or delete old rows. A late Stop can still pair by session/turn.
    // Recent prompts, recently queued work and every live lease take priority.
    const now=Date.now();
    if(checkQueue && db.prepare(`SELECT 1 FROM turns WHERE project=? AND completed=0 AND
      (lease>? OR updated>?) LIMIT 1`).get(key,now,now-3600000)) stop('busy');
    return record;
  } finally { db.close(); }
}

function managedCodex(ctx,activate) {
  const {home,dir,run,root,resources,bundle,version}=ctx;
  const call=(...args)=>run(home,args);
  const statePath=join(dir,'codex-plugin.json');
  const raw=read(statePath), state=JSON.parse(raw), args=state.args;
  check(state.enabled===true && state.version===1 && state.root===root && Array.isArray(args) &&
    args.length===7 && args[0]==='@global' && args[1]===join(dir,'capture.sqlite') &&
    args[4]==='@plugin' && args[5]===root && /^[a-f0-9-]{36}$/.test(args[6]) &&
    hash(JSON.stringify(args))===state.argsHash);
  const sources=call('marketplace','list').marketplaces.filter(m=>m.name==='idealoom-local');
  const source=sources[0]?.root;
  check(sources.length===1 && sources[0].marketplaceSource?.sourceType==='local' &&
    sources[0].marketplaceSource.source===source &&
    /^[a-f0-9]{16}\/marketplace$/.test(relative(join(dir,'connect'),source)) && realpathSync(source)===source);
  const list=()=>call('list','--marketplace','idealoom-local').installed.filter(p=>p.pluginId===codexName);
  const active=list();
  check(active.length===1 && active[0].enabled && active[0].version===version.installed &&
    root===join(home,'.codex/plugins/cache/idealoom-local/idealoom',version.installed));
  const manifest=json(join(source,'.agents/plugins/marketplace.json'));
  check(manifest.name==='idealoom-local' && manifest.plugins?.length===1 &&
    manifest.plugins[0].name==='idealoom' && manifest.plugins[0].source?.path==='./plugins/idealoom');
  const original=join(source,'plugins/idealoom');
  const old=json(join(original,'plugin.json')), cache=json(join(root,'plugin.json'));
  check(old.version===version.installed && old.name==='idealoom' && cache.version===old.version);
  // Older local installations can have different marketplace display copy.
  // All actual hook and runtime bytes must be identical for a safe rollback.
  const runtime=folder=>Object.fromEntries(paths(folder).filter(n=>/^(scripts|hooks|runtime)\//.test(n))
    .map(n=>[n,hash(readFileSync(join(folder,n)))]));
  check(JSON.stringify(runtime(original))===JSON.stringify(runtime(root)));
  const hooks='hooks/hooks.json';
  check(hash(readFileSync(join(root,hooks)))===bundle.files['marketplace/plugins/idealoom/'+hooks]);
  const parent=dirname(source), next=join(parent,'incoming-'+randomUUID()), saved=join(parent,'backup-'+randomUUID());
  const target=join(dirname(root),version.target);
  check(!existsSync(target));
  stage(parent,next,section(bundle,'marketplace/'),fileReader(join(resources,'marketplace')));
  const updated={...state,root:target,args:[...args],configuredAt:new Date().toISOString()};
  updated.args[5]=target;
  updated.argsHash=hash(JSON.stringify(updated.args));
  const nextState=bytes(updated);
  const install=(path,expected)=>{
    const result=call('add',codexName);
    const installed=list();
    check(result.installedPath===path && result.version===expected && installed.length===1 &&
      installed[0].version===expected && installed[0].enabled===true);
  };
  checkConnection(ctx);
  let moved=false, switched=false, rebound=false;
  try {
    check(read(statePath)===raw);
    renameSync(source,saved); moved=true;
    renameSync(next,source); switched=true;
    install(target,version.target);
    verify(target,section(bundle,'marketplace/plugins/idealoom/'));
    replace(statePath,raw,nextState); rebound=true;
    activate(target);
  } catch(error) {
    try {
      if(rebound) replace(statePath,nextState,raw);
      if(switched) renameSync(source,next);
      if(moved) renameSync(saved,source);
      if(switched) install(root,version.installed);
    } catch {stop('recover');}
    stop('failed');
  }
  return 'updated';
}

// Only rewrite the three exact commands from an existing Connect activation.
// Retain the activation, model path, graph, permissions and unrelated Hooks.
function managedHooks(ctx,activate) {
  const {id,home,dir,root,resources,bundle,version}=ctx;
  const grok=id==='grok-build';
  const parent=join(dir,'connect',id);
  const rel='integrations/'+id+'/capture.js';
  const name=relative(parent,root);
  check(/^[a-f0-9]{16}-[a-f0-9]{16}$/.test(name) && realpathSync(root)===root &&
    name.startsWith(hash(readFileSync(join(root,rel))).slice(0,16)+'-'));
  const statePath=join(dir,id+'.json');
  const raw=read(statePath), state=JSON.parse(raw);
  check(state.enabled===true && state.directory===join(home,'IdeaLoom') && state.script===join(root,rel)
    && (grok ? state.surface==='desktop' && state.delivery==='plugin' : state.delivery==='settings-hooks'));
  const prefix=id+'/package/';
  const target=join(parent,bundle.files[prefix+rel].slice(0,16)+'-'+bundle.build);
  const script=join(target,rel);
  stage(parent,target,section(bundle,prefix),fileReader(join(resources,prefix)));
  const command=path=>[state.node,path,'hook',dir,state.activation]
    .map(s=>"'"+s.replaceAll("'","'\\''")+"'").join(' ');
  const cursor=join(home,'.cursor/plugins/local/idealoom');
  const config=grok ? join(cursor,'hooks/hooks.json') : join(home,'.claude/settings.json');
  const oldConfig=read(config), doc=JSON.parse(oldConfig);
  check(doc.disableAllHooks!==true);
  const events=grok?['beforeSubmitPrompt','afterAgentResponse','stop']:['UserPromptSubmit','Stop','StopFailure'];
  const changes=[];
  if(grok) {
    const file=join(cursor,'.cursor-plugin/plugin.json');
    const before=read(file);
    check(before===bytes(json(join(root,'integrations/grok-build/plugin.json'))) && doc.version===1);
    changes.push([file,before,bytes(json(join(target,'integrations/grok-build/plugin.json')))]);
  }
  for(const event of events) {
    const commands=grok?doc.hooks[event]:doc.hooks[event].flatMap(item=>item.hooks??[]);
    const matches=commands.filter(h=>h.command?.includes('/'+id+'/capture.js'));
    check(matches.length===1 && matches[0].command===command(state.script) &&
      matches[0].type==='command' && matches[0].enabled!==false && matches[0].timeout===10);
    matches[0].command=command(script);
  }
  changes.push([config,oldConfig,bytes(doc)],[statePath,raw,bytes({...state,script})]);
  checkConnection(ctx);
  const undo=[];
  try {
    for(const [file,old,value] of changes) {
      replace(file,old,value);
      undo.unshift([file,value,old]);
    }
    for(const [file,,value] of changes) check(read(file)===value);
    activate(target);
  } catch {
    let failed=false;
    for(const args of undo) try {replace(...args);} catch {failed=true;}
    stop(failed?'recover':'failed');
  }
  return 'updated';
}


// Desktop's own CLI is the only writer of its reserved profile. No direct
// node_modules copies, no pnpm calls and no attempts to close a running host.
function managedDeepSeek(ctx,activate,unpack) {
  const {dir,home,resources,bundle,root,version,index,id}=ctx;
  const name=index[id].name;
  const profile=join(home,'.dsh/profiles/desktop');
  const config=join(profile,'package.json');
  const manager='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
  if(!existsSync(manager)||!existsSync(config)||!unpack) return 'host';
  const host=execFileSync('/usr/libexec/PlistBuddy',['-c','Print CFBundleShortVersionString',
    '/Applications/DeepSeek Harness.app/Contents/Info.plist'],{encoding:'utf8'}).trim();
  const before=json(config);
  const dep=before.dependencies?.[name];
  if(before.name!=='dsh-profile-desktop'||!before.dsh?.profile?.bundles?.includes(name)||
     typeof dep!=='string'||!/^(file|link):\//.test(dep)) return 'host';
  const previous=dep.slice(5), linked=dep.startsWith('link:');
  if(!existsSync(previous) || realpathSync(previous)!==previous) return 'host';
  const validated=(read,expected)=>{
    const pkg=JSON.parse(read('package.json'));
    check(pkg.name===name && pkg.version===expected && !pkg.scripts &&
      pkg.dsh?.bundle?.patch==='./cordis.patch.yml' && pkg.engines?.dsh?.split(' || ').includes(host));
    return adapterInfo(id,read);
  };
  const verified=(data,expected)=>{
    const files=unpack(data);
    return validated(name=>files.get('package/'+name),expected);
  };
  const manifest=data=>Object.fromEntries([...unpack(data)].map(([key,bytes])=>{
    check(key.startsWith('package/'));
    return [key.slice(8),hash(bytes)];
  }));
  let archive, prior, previousFiles;
  if(linked) {
    // Older Connect linked a directory. Only migrate pristine, known releases.
    const key=relative(join(dir,'connect/deepseek'),previous);
    const known=JSON.parse(readFileSync(new URL('legacy-deepseek.json',import.meta.url)));
    if(root!==previous || !/^[a-f0-9]{64}$/.test(key)) return 'host';
    previousFiles=known[key];
    if(!previousFiles) {
      const saved=join(dir,'connect/deepseek-archives',key+'.tgz');
      if(!existsSync(saved) || realpathSync(saved)!==saved || lstatSync(saved).size>8000000) return 'host';
      const data=readFileSync(saved);
      check(hash(data)===key);
      previousFiles=manifest(data);
    }
    verify(previous,previousFiles);
    prior=validated(fileReader(previous),version.installed);
  } else {
    if(!previous.endsWith('.tgz') || !lstatSync(previous).isFile() || lstatSync(previous).size>8000000) return 'host';
    archive=readFileSync(previous);
    prior=verified(archive,version.installed);
    check(isDeepStrictEqual(prior,adapterInfo(id,fileReader(root))));
  }
  const artifact='idealoom-deepseek-plugin.tgz';
  const data=fileReader(resources)(artifact);
  const next=verified(data,version.target);
  check(hash(data)===bundle.files[artifact] && compareAdapter(index[id],next).status==='current');
  const parent=folder(join(dir,'connect','deepseek-archives'));
  function preserve(bytes) {
    const file=join(parent,hash(bytes)+'.tgz');
    if(!existsSync(file))replace(file,undefined,bytes);
    check(realpathSync(file)===file && hash(readFileSync(file))===hash(bytes));
    return file;
  }
  // Desktop's package manager cannot reliably change an existing link:
  // dependency into file: in place. Keep each installation on its own track.
  const saved=preserve(data), rollback=linked?previous:preserve(archive);
  const target=linked?join(dirname(previous),hash(data)):saved;
  const scheme=linked?'link:':'file:';
  if(linked) {
    const files=unpack(data);
    stage(dirname(previous),target,manifest(data),name=>files.get('package/'+name));
  }
  const location=join(profile,'node_modules',name);
  function install(path,expected) {
    execFileSync(manager,['plugin','--profile','desktop','add','--offline','--ignore-scripts',path],{
      cwd:home,timeout:30000,stdio:['ignore','pipe','pipe'],
      env:{HOME:home,PATH:'/usr/bin:/bin',CI:'1',LANG:'en_US.UTF-8'}
    });
    const after=json(config);
    check(after.dependencies?.[name]===scheme+path);
    after.dependencies[name]=dep;
    check(isDeepStrictEqual(before,after));
    const installed=realpathSync(location);
    check(isDeepStrictEqual(expected,adapterInfo(id,fileReader(installed))));
    return installed;
  }
  checkConnection(ctx);
  check(isDeepStrictEqual(before,json(config)));
  try {
    const installed=install(target,next);
    activate(installed);
    return 'updated';
  } catch(error) {
    try {
      const after=json(config);
      if(isDeepStrictEqual(before,after) && existsSync(location) &&
         isDeepStrictEqual(prior,adapterInfo(id,fileReader(location)))) {
        if(/fully quit|running/i.test(String(error.stderr))) return 'quit';
        return 'host';
      }
      // If another tool changed the profile, leave it alone for manual review.
      if(after.dependencies?.[name]!==scheme+target) return 'recover';
      after.dependencies[name]=dep;
      if(!isDeepStrictEqual(before,after)) return 'recover';
      if(linked) verify(previous,previousFiles);
      install(!linked && existsSync(previous)&&hash(readFileSync(previous))===hash(archive)?previous:rollback,prior);
      return 'failed';
    } catch {return 'recover';}
  }
}

export function effectiveVersions(home,index,core,versions) {
  for(const [id,v] of Object.entries(versions)) {
    v.active=false;
    if(!v.installed) continue;
    try {
      const dir=join(home,'.idealoom');
      v.baseline=checkConnection({home,id,dir},false).updatedAt;
      v.active=true;
    } catch { /* A missing or disconnected receipt never opts in. */ }
    try {
      const adapter=realpathSync(location(id,home,index[id]));
      const selected=core.selectedRelease(join(home,'.idealoom'),id,adapter);
      if(selected && selected.digest===index[id].core && ['current','different'].includes(v.status) &&
          !v.changes.includes('capture') && selected.abi===(index[id].abi??1) &&
          (!index[id].coreVersion || selected.coreVersion===index[id].coreVersion)) {
        v.status='current';
        v.changes=[];
        v.shared=true;
      }
    } catch { /* standalone, unregistered or corrupt release */ }
  }
  return versions;
}

export function maintain({home,id,resources,index,core,build,unpack,deepSeekRunning=false,run=invoke}) {
  let guard;
  try {
    check(['codex','claude-code','grok-build','deepseek-harness'].includes(id));
    check(Number.isSafeInteger(build) && build>0);
    const dir=join(home,'.idealoom');
    const expected=index[id];
    if(!existsSync(join(dir,'capture.sqlite'))) return 'inactive';
    guard=maintenanceLock(dir);
    const bundle=json(join(resources,'bundle.json'));
    check(/^[0-9a-f]{16}$/.test(bundle.build));
    const path=location(id,home,expected);
    if(!path) return 'missing';
    const root=realpathSync(path);
    if(id!=='deepseek-harness') check(path===root);
    const current=adapterInfo(id,fileReader(root));
    const version=compareAdapter(expected,current);
    if(version.status==='newer') return 'newer';
    if(expected.core!==core.coreDigest(fileReader(join(resources,'marketplace/plugins/idealoom/runtime')))) return 'manual';
    if(version.status==='different' && version.changes.includes('capture')) return 'manual';
    const context={home,id,resources,index,core,build,run,dir,bundle,root,version};
    checkConnection(context);
    if(id==='deepseek-harness') {
      const file=join(dir,'dsh-native-status.json');
      const status=existsSync(file)&&json(file);
      let live=deepSeekRunning;
      if(status && status.stage!=='stopped' && Number.isSafeInteger(status.pid) && status.pid>0) {
        try {process.kill(status.pid,0); live=true;} catch {}
      }
      if(status && status.stage!=='stopped' && (live || !status.pid)) {
        if(status.pending>0 || status.openTurns>0) return 'busy';
        if(status.adapterVersion!==version.installed) return 'restart';
      }
      if(version.status==='older') {
        const name='idealoom-deepseek-plugin.tgz';
        check(hash(fileReader(resources)(name))===bundle.files[name]);
        if(live) return 'quit';
        if(!unpack) return 'host';
        return managedDeepSeek(context,prepareCore(context),unpack);
      }
    }
    const activate=prepareCore(context);
    if(version.status==='older') {
      return id==='codex'?managedCodex(context,activate):managedHooks(context,activate);
    }
    // Same ABI and identical adapter. Refresh only the local core.
    activate(root);
    return 'ready';
  } catch(e) {return [5,6].includes(e.errcode)?'busy':e.state??'failed';}
  finally { guard?.close(); }
}
