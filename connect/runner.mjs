// Native, bundled resources only. The browser can name a host, never a path,
// command, package URL, workspace, or profile.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, lstatSync, writeFileSync, existsSync, readFileSync, mkdirSync, cpSync, realpathSync, renameSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const json = p => JSON.parse(readFileSync(p,'utf8'));
const digest = value => createHash('sha256').update(value).digest('hex');
// Earlier 0.1.6 bundles shared a version with the new viewer. Only these
// reviewed runtime variants are accepted when resuming a prior activation.
const compatible = new Map([
  ['runtime/src/loom-viewer-launch.js',['4d9194accae7386dbad4c38be3ae8a7d5ed1c8d1748124ad17ab50d69b1d95b7','eda995df832e468543cade6b276fee8502197b90c53963ca9f1d930de88ed2ad']],
  ['runtime/src/loom-viewer-server.js',['cfa66689e337f7b3fe67168aacd6c61e95a3d28b077bd571933d4af7c0a12192',
    '125ce3fb7e35db98d0023b2869c3cb800bf92773f6e795406be3dccc2c63ad5b']],
  ['runtime/src/viewer-capture-store.js',['18ee5d4ed67a99e01358190d451da5f0ded5436b936d48d8bd989eac87771736']],
]);
function consumeClick(dir,host,activation,removedAt) {
  const path=join(dir,host+'-connect-click.json');
  const used=path+'.'+process.pid;
  try { renameSync(path,used); } catch { return false; }
  try {
    const click=json(used);
    const age=Date.now()-click.time;
    return age>=0 && age<30000 && click.time>=Date.parse(removedAt) && activation && click.activation===activation;
  } catch { return false; }
  finally { rmSync(used,{force:true}); }
}
const stop = message => { throw new ConnectError(message); };
class ConnectError extends Error {}
const run = (file, args, extra={}) => {
  try {
    return execFileSync(file,args,{ encoding:'utf8', timeout:90000, maxBuffer:8*1024*1024,
      stdio:['ignore','pipe','pipe'], env:{...process.env, IDEALOOM_NO_OPEN:'1', IDEALOOM_VIEWER_PORT:'4185', ...extra} });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || '').trim().split('\n')
      .map(line => line.trim()).find(line => line && !line.startsWith('file:') && !line.startsWith('at ')
        && !line.startsWith('Node.js') && !line.startsWith('Error:'));
    const message = String(error?.stderr || error?.message || '');
    const portBusy = message.match(/端口 \d+ 已被其他服务或不兼容的图谱占用。/);
    if (portBusy) stop(portBusy[0] + ' 请先关闭占用 4185 的旧预览，或重启本机图谱后再连接。');
    if (detail && !detail.includes('Command failed') && detail.length < 180) {
      stop('客户端命令未完成：' + detail);
    }
    stop('客户端命令未完成。请检查客户端版本、插件权限和网络后重试。');
  }
};

export function connect(action, {home=homedir(), resources=dirname(fileURLToPath(import.meta.url)),
    execute=run, apps='/Applications', machine=hostname()}={}) {
  if (!['codex','codex-reopen','codex-inspect','codex-restore','claude-code','claude-code-reopen','claude-code-inspect',
    'deepseek','deepseek-reopen','deepseek-finish','deepseek-stage',
    'grok-build','grok-build-reopen','grok-build-inspect','grok-build-migrate'].includes(action)) stop('未知客户端。');
  const manifest=json(join(resources,'bundle.json'));
  const codex=action.startsWith('codex');
  const claude=action.startsWith('claude-code');
  const grok=action.startsWith('grok-build');
  const entry=manifest.adapters.find(x=>x.id===(codex?'codex':claude?'claude-code':grok?'grok-build':'deepseek-harness'));
  const dir=join(home,'.idealoom');
  const app=grok ? ['Grok Build.app','Cursor.app'].map(name=>join(apps,name,'Contents')).find(existsSync)
    : claude ? join(apps,'Claude.app','Contents')
    : join(apps,codex?'ChatGPT.app':'DeepSeek Harness.app','Contents');
  if(grok && !app) stop('未找到 Grok Build 或 Cursor 桌面端。终端版请复制 Grok Build 接入指令。');
  if(claude && !existsSync(app)) stop('未找到 Claude 桌面端。也可复制 Claude Code 接入指令，在终端用 claude 验证。');
  if (!existsSync(app)) stop('请先将对应桌面客户端安装到「应用程序」。');
  const version=execute('/usr/libexec/PlistBuddy',['-c','Print CFBundleShortVersionString',join(app,'Info.plist')]).trim();
  const check = (root, prefix, subset=()=>true, resume=false) => {
    for(const [path,hash] of Object.entries(manifest.files)) {
      if(!path.startsWith(prefix)||!subset(path)) continue;
      const file=join(root,path===prefix?path:path.slice(prefix.length));
      const actual=existsSync(file) && realpathSync(file)===file ? digest(readFileSync(file)) : null;
      if(actual!==hash && !(resume && entry.packageVersion==='0.1.6' && compatible.get(path.slice(prefix.length))?.includes(actual)))
        stop('插件文件不一致（'+path.split('/').pop()+'）');
    }
  };
  const invoke = (path,args,env) => JSON.parse(execute(process.execPath,[path,...args],env));
  const viewer = result => {
    if (result.viewerUrl !== 'http://127.0.0.1:4185/') stop('本机图谱未启动，请检查端口 4185。');
    return {url:result.viewerUrl};
  };
  const device=digest(JSON.stringify([machine,home])).slice(0,24);
  const key=digest(JSON.stringify(['loom',device,entry.id])).slice(0,24);
  const receipt=join(home,'IdeaLoom','loom-'+key+'.json');
  const previous=existsSync(receipt)?json(receipt):null;
  function openViewer(...args) {
    check(join(resources,'marketplace'),'marketplace/');
    check(resources,'open-viewer.mjs');
    return viewer(invoke(join(resources,'open-viewer.mjs'),args));
  }
  if(claude){
    const prefix='claude-code/package/';
    const relative='integrations/claude-code/capture.js';
    const bundled=join(resources,prefix);
    if(![relative,'package.json','integrations/claude-code/plugin.js','integrations/claude-code/plugin.json']
      .every(file=>manifest.files[prefix+file])) stop('缺少 Claude Code 接入包。');
    check(bundled,prefix);
    const pkg=json(join(bundled,'package.json'));
    if(pkg.name!==entry.packageName || pkg.version!==entry.packageVersion) stop('Claude Code 接入包与索引不匹配。');
    const parent=join(dir,'connect','claude-code');
    const root=join(parent,manifest.files[prefix+relative].slice(0,16)+'-'+manifest.build);
    const script=join(root,relative);
    const statePath=join(dir,'claude-code.json');
    const state=existsSync(statePath) && json(statePath);
    const current=state?.enabled && state.script===script && state.delivery==='settings-hooks';
    if(existsSync(root)) check(root,prefix);
    const ready=current && existsSync(script) && invoke(script,['inspect']).enabled;
    if(action==='claude-code-inspect') return {version,installed:Boolean(ready),delivery:state?.delivery};
    if(ready) return {...openViewer(),reused:true};
    const migrate=state?.enabled && !current;
    if(migrate){
      const folder=state.script?.slice(parent.length+1,-relative.length-1);
      if(!/^[a-f0-9]{16}-[a-f0-9]{16}$/.test(folder)
        || state.script!==join(parent,folder,relative) || state.directory!==join(home,'IdeaLoom'))
        stop('已有其他 Claude Code 接入。请复制专用指令核对版本，避免重复采集。');
    }
    if(action==='claude-code-reopen') return {needsConsent:true};
    if(!existsSync(root)){
      mkdirSync(parent,{recursive:true,mode:0o700});
      const tmp=mkdtempSync(join(parent,'staging-'));
      try { cpSync(bundled,tmp,{recursive:true}); check(tmp,prefix); renameSync(tmp,root); }
      finally { rmSync(tmp,{recursive:true,force:true}); }
    }
    check(root,prefix);
    const result=viewer(invoke(script,['enable',...(migrate ? ['--migrate'] : [])]));
    try { execute('/usr/bin/open',['-a','Claude']); } catch { /* Viewer still marks configured. */ }
    return result;
  }
  if(grok){
    const prefix='grok-build/package/';
    const relative='integrations/grok-build/capture.js';
    const bundled=join(resources,prefix);
    if(![relative,'package.json','integrations/grok-build/plugin.js','integrations/grok-build/plugin.json']
      .every(file=>manifest.files[prefix+file])) stop('缺少 Grok Build 接入包。');
    check(bundled,prefix);
    const pkg=json(join(bundled,'package.json'));
    if(pkg.name!==entry.packageName || pkg.version!==entry.packageVersion) stop('Grok Build 接入包与索引不匹配。');
    const parent=join(dir,'connect','grok-build');
    const root=join(parent,manifest.files[prefix+relative].slice(0,16)+'-'+manifest.build);
    const script=join(root,relative);
    const statePath=join(dir,'grok-build.json');
    const state=existsSync(statePath) && json(statePath);
    const current=state?.enabled && state.script===script && state.surface==='desktop' && state.delivery==='plugin';
    if(existsSync(root)) check(root,prefix);
    const ready=current && existsSync(script) && invoke(script,['inspect']).enabled;
    if(action==='grok-build-inspect') return {version,installed:Boolean(ready),surface:state?.surface,delivery:state?.delivery};
    if(ready) return {...openViewer(),reused:true};
    const migrate=state?.enabled && !current;
    if(migrate){
      // Only migrate a prior Connect installation. Never run a script named by the old state.
      const folder=state.script?.slice(parent.length+1,-relative.length-1);
      if(state.surface!=='desktop' || !/^[a-f0-9]{16}-[a-f0-9]{16}$/.test(folder)
        || state.script!==join(parent,folder,relative) || state.directory!==join(home,'IdeaLoom'))
        stop('已有其他 Grok Build 接入。请复制专用指令核对版本与客户端，避免重复采集。');
    }
    if(action==='grok-build-reopen') return migrate ? {needsConsent:true,migrate:true} : {needsConsent:true};
    if(Boolean(migrate)!==(action==='grok-build-migrate')) stop('接入状态已变化，请重新连接。');
    if(!existsSync(root)){
      mkdirSync(parent,{recursive:true,mode:0o700});
      const tmp=mkdtempSync(join(parent,'staging-'));
      try { cpSync(bundled,tmp,{recursive:true}); check(tmp,prefix); renameSync(tmp,root); }
      finally { rmSync(tmp,{recursive:true,force:true}); }
    }
    check(root,prefix);
    return viewer(invoke(script,['enable','desktop',...(migrate ? ['--migrate'] : [])]));
  }
  if(!codex){
    if(!entry.compatibility.dsh.split(' || ').includes(version)) stop('当前 DeepSeek Harness '+version+' 未适配，请使用通用指令检查兼容性。');
    check(resources,entry.artifact);
    check(resources,'harness-connect.mjs');
    const statusPath=join(dir,'dsh-native-status.json');
    const status=existsSync(statusPath)?json(statusPath):null;
    let loaded=false;
    if(status?.harness===entry.id && status.adapterVersion===entry.packageVersion && Number.isFinite(Date.parse(status.installedAt)) &&
       status.stage && status.stage!=='stopped' && Number.isSafeInteger(status.pid) && status.pid>0){
      try { process.kill(status.pid,0); loaded=true; } catch { /* stale receipt */ }
    }
    // The profile must not depend on an app bundle that Sparkle will replace.
    const archive=()=>{
      const sum=manifest.files[entry.artifact];
      if(!/^[a-f0-9]{64}$/.test(sum)) stop('缺少 DeepSeek 插件校验值。');
      const parent=join(dir,'connect','deepseek-archives');
      mkdirSync(parent,{recursive:true,mode:0o700});
      if(realpathSync(parent)!==parent) stop('请检查本机插件目录。');
      const file=join(parent,sum+'.tgz');
      const data=readFileSync(join(resources,entry.artifact));
      if(digest(data)!==sum) stop('插件文件不一致。');
      if(!existsSync(file)) writeFileSync(file,data,{flag:'wx',mode:0o600});
      if(realpathSync(file)!==file || !lstatSync(file).isFile() || digest(readFileSync(file))!==sum)
        stop('本机安装包已变化，请检查来源。');
      return file;
    };
    if(action==='deepseek-stage') {
      if(loaded) return {loaded:true};
      const profile=join(home,'.dsh/profiles/desktop');
      const config=join(profile,'package.json');
      if(!existsSync(config)) return {fallback:true,package:archive()};
      const current=json(config);
      const name=entry.packageName;
      if(current.name!=='dsh-profile-desktop' || !Array.isArray(current.dsh?.profile?.bundles)) return {fallback:true,package:archive()};
      if(current.dependencies?.[name] || current.dsh.profile.bundles.includes(name) ||
          existsSync(join(profile,'node_modules',name,'package.json')))
        stop('已安装 IdeaLoom，请在 DeepSeek 插件页检查启用状态、版本或重启提示。');
      const hash=manifest.files[entry.artifact];
      if(!/^[a-f0-9]{64}$/.test(hash)) stop('缺少 DeepSeek 插件校验值。');
      // Retain the verified directory as an offline fallback for older clients.
      const parent=join(dir,'connect','deepseek');
      mkdirSync(parent,{recursive:true,mode:0o700});
      if(realpathSync(parent)!==parent) stop('请检查本机插件目录。');
      const tmp=mkdtempSync(join(parent,'.stage-'));
      const folder=join(parent,hash);
      try {
        execute('/usr/bin/tar',['-xzf',join(resources,entry.artifact),'-C',tmp]);
        const source=join(tmp,'package');
        const pkg=json(join(source,'package.json'));
        if(pkg.name!==name || pkg.version!==entry.packageVersion || !pkg.engines?.dsh?.split(' || ').includes(version)
          || pkg.dsh?.bundle?.patch!=='./cordis.patch.yml' || pkg.scripts) stop('插件包信息不匹配。');
        const signature=root=>readdirSync(root,{recursive:true}).sort().map(p=>{
          const file=join(root,p),stat=lstatSync(file);
          if(realpathSync(file)!==file || !(stat.isFile()||stat.isDirectory())) stop('请检查本机插件目录。');
          return [p,stat.isFile()?digest(readFileSync(file)):null];
        });
        const files=signature(source);
        if(!existsSync(folder)) renameSync(source,folder);
        if(JSON.stringify(signature(folder))!==JSON.stringify(files)) stop('本机插件目录已变化，请检查来源。');
        return {folder,package:archive(),name,pluginVersion:pkg.version};
      } finally { rmSync(tmp,{recursive:true,force:true}); }
    }
    if(action==='deepseek' || (!loaded && action==='deepseek-reopen')) {
      const file=action==='deepseek-reopen'?archive():join(resources,entry.artifact);
      const result={version,loaded,package:file};
      if(action==='deepseek-reopen') {
        const hash=manifest.files[entry.artifact];
        if(!hash) stop('未找到安装包校验值。');
        result.prompt=[
          '请用 plugin_manager 接入 IdeaLoom，仅处理当前 DeepSeek Harness profile。我同意插件在沙箱外处理该配置的新对话，使用模型自动整理并产生相应用量。先检查并复用已安装的匹配插件，避免重复采集。',
          '本机插件包 '+JSON.stringify(file)+'，SHA-256 '+hash+'，包名 '+entry.packageName+'，版本 '+entry.packageVersion+'。',
          '需要安装时先核验摘要、清单和兼容性，用 install_bundle 指定该绝对路径。升级或替换旧包前请先说明并征得同意，保留其他设置。按客户端要求申请授权。',
          '确认启用和实际加载后让 Connect 自动登记，提示我在新对话验证。没有工具、校验失败或需要重启时请明确告知，不修改 profile 文件，不扫描历史，不宣称已验证。'
        ].join('\n');
      }
      return result;
    }
    if(loaded && previous?.saveMode!=='manual' && !previous?.removed &&
        ['connected','captured','capturing','configured','organize_failed','error'].includes(previous?.status))
      return {...openViewer(),reused:true};
    if(action==='deepseek-reopen' && !(previous?.removed && previous.status==='disconnected'
      && previous.saveMode==='automatic' && consumeClick(dir,'deepseek',status.installedAt,previous.updatedAt)))
      return {needsConsent:true};
    if(!loaded) stop('没有插件启动记录，请在 DeepSeek 中启用 IdeaLoom。');
    if(status.pending>0) stop('正在整理对话，请稍后重试。');
    return openViewer('deepseek',status.installedAt,String(status.pid),previous?.removed ? previous.updatedAt : '');
  }
  const cli=join(app,'Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
  if(!existsSync(cli)) stop('未找到桌面端自带的 Codex CLI，请复制通用接入指令交给 Agent。');
  const call=(...args)=>JSON.parse(execute(cli,['plugin',...args,'--json']));
  const config=join(home,'.codex');
  const legacy=p=>existsSync(p)&&/viewer-capture\.js|codex-capture\.js/.test(readFileSync(p,'utf8'));
  if(legacy(join(config,'hooks.json'))) stop('检测到旧版 IdeaLoom Hook，请先停用旧入口，避免重复记录。');
  const name='idealoom-local', id='idealoom@'+name;
  const source=call('marketplace','list').marketplaces.find(m=>m.name===name);
  const installed=()=>call('list','--marketplace',name).installed.find(p=>p.pluginId===id);
  let plugin=source && installed();
  // A reviewed 0.1.6 installation may reopen its own activation only.
  // Never install, execute or enable a different-version cache.
  const prior = plugin?.version==='0.1.6' && ['0.1.7','0.1.8','0.1.9'].includes(entry.packageVersion);
  const installedPreview = ['0.1.7','0.1.8'].includes(plugin?.version) && ['0.1.8','0.1.9'].includes(entry.packageVersion) && plugin.version!==entry.packageVersion;
  if(plugin && !prior && !installedPreview && plugin.version!==entry.packageVersion) stop('检测到其他版本的 IdeaLoom。为保护已有配置，请先在 Codex 管理旧版插件。');
  const root=join(config,'plugins/cache',name,'idealoom',prior || installedPreview ? plugin.version : entry.packageVersion);
  const stateFile=join(dir,'codex-plugin.json');
  const state=existsSync(stateFile)?json(stateFile):null;
  if(plugin && plugin.enabled!==true) stop('请在 Codex 插件设置中启用已安装的 IdeaLoom，然后重试。');
  const checkInstalled=()=>check(root,'marketplace/plugins/idealoom/');
  if(prior) {
    if(!state?.enabled || state.root!==root) stop('请先更新已停用的 Codex 插件。');
    const prefix='marketplace/plugins/idealoom/';
    const files=Object.keys(manifest.files).filter(k=>k.startsWith(prefix) &&
      /^(plugin\.json|hooks\/|scripts\/|runtime\/(?!web\/))/.test(k.slice(prefix.length))).sort();
    const fingerprint=digest(JSON.stringify(files.map(k=>{
      const file=join(root,k.slice(prefix.length));
      return [k,realpathSync(file)===file && digest(readFileSync(file))];
    })));
    if(fingerprint!=='0b320dc06d9d59254db1cf164050af713f11ba55f4148d8dfd023454d315f5a8')
      stop('已安装的 Codex 插件与已验证版本不一致。');
  } else if(plugin) check(root,'marketplace/plugins/idealoom/',p=>p.includes('/hooks/')||p.endsWith('/scripts/capture.mjs'));
  // Existing 0.1.7/0.1.8 activations may open the signed app's viewer only. Neither
  // execute an older runtime nor change hook permissions as part of an upgrade.
  if(installedPreview && action!=='codex-inspect') {
    if(action!=='codex-restore' && state?.enabled && state.root===root &&
        previous?.scope==='harness' && previous.harness==='codex' && previous.id===key &&
        previous.saveMode==='automatic' && !previous.removed &&
        ['connected','captured','capturing','configured','organize_failed','error'].includes(previous.status))
      return {...openViewer(),reused:true};
    if(state?.enabled && state.root===root && previous?.id===key && previous.harness==='codex' &&
        previous.scope==='harness' && previous.removed && previous.status==='disconnected' &&
        previous.saveMode==='automatic' && previous.updatedAt && action!=='codex-restore') {
      if(action==='codex-reopen') return {needsConsent:true};
      const args=state.args;
      if(state.version!==1 || !Array.isArray(args) || args.length!==7 || args[0]!=='@global' ||
          args[1]!==join(dir,'capture.sqlite') || args[4]!=='@plugin' || args[5]!==root ||
          !/^[a-f0-9-]{36}$/.test(args[6]) || state.argsHash!==digest(JSON.stringify(args)))
        stop('原有授权记录无效。');
      return {...openViewer('resume',previous.updatedAt,state.argsHash),resumed:true};
    }
    stop('请在 IdeaLoom 的「用量与连接」中检查 Codex 连接。原有插件和钩子未改动。');
  }
  if(action==='codex-restore') {
    const removed=previous?.removed===true && previous.status==='disconnected';
    const args=state?.args;
    if(!plugin || !state?.enabled || state.root!==root || !Array.isArray(args) || args[5]!==root ||
        args[1]!==join(dir,'capture.sqlite') || state.argsHash!==digest(JSON.stringify(args)) ||
        previous?.id!==key || previous.harness!=='codex' || previous.scope!=='harness' || previous.saveMode!=='automatic' ||
        (!removed && (previous.removed || !['configured','capturing','captured','connected','organize_failed','error'].includes(previous.status))))
      stop('请先确认现有 Codex 插件与自动保存授权。');
    if(!prior) check(root,'marketplace/plugins/idealoom/',p=>/\/(plugin\.json|hooks\/|scripts\/|runtime\/(?!web\/))/.test(p));
    check(resources,'restore-hooks.mjs');
    return import('./restore-hooks.mjs').then(async ({restoreHooks})=>{
      await restoreHooks(cli,config,root,()=>{
        const current=json(stateFile), latest=json(receipt);
        if(!current.enabled || current.argsHash!==state.argsHash || current.root!==root || latest.removed!==previous.removed || latest.status!==previous.status ||
           latest.updatedAt!==previous.updatedAt || !consumeClick(dir,'codex-restore',state.argsHash,previous.updatedAt)) return false;
        const marker=join(dir,'codex-recheck.json');
        const tmp=marker+'.'+process.pid;
        writeFileSync(tmp,JSON.stringify({id:key,updatedAt:latest.updatedAt}),{mode:0o600,flag:'wx'});
        renameSync(tmp,marker);
        return true;
      });
      if(removed) return {...openViewer('resume',previous.updatedAt,state.argsHash),restored:true,resumed:true};
      return {url:'http://127.0.0.1:4185/',restored:true};
    }).catch(()=>stop('未能确认两个 Hook 已启用，请在 Codex 设置中检查信任状态。'));
  }
  if(action==='codex-inspect') return {version,installed:!!plugin,enabled:!!plugin && state?.enabled===true && state.root===root};
  // A URL alone must never authorize installation, reactivation or a queue reset.
  if(action==='codex-reopen' && (!plugin || !state?.enabled || state.root!==root)) return {needsConsent:true};
  if(!plugin){
    if(state?.enabled || existsSync(root)) stop('检测到已有插件记录，请先在 Codex 中核实插件来源和启用状态。');
    check(join(resources,'marketplace'),'marketplace/');
    const parent=join(dir,'connect',manifest.build);
    const target=join(parent,'marketplace');
    if(source && source.root!==target) stop('已有同名插件源，请在 Codex 中核对来源。连接程序不会替换它。');
    mkdirSync(parent,{recursive:true,mode:0o700});
    if(!existsSync(target)){
      const tmp=mkdtempSync(join(parent,'staging-'));
      try { cpSync(join(resources,'marketplace'),tmp,{recursive:true}); renameSync(tmp,target); }
      finally { rmSync(tmp,{recursive:true,force:true}); }
    }
    check(target,'marketplace/');
    if(!source) call('marketplace','add',target);
    const added=call('add',id);
    if(added.installedPath!==root||added.version!==entry.packageVersion) stop('安装结果与预期不符，已停止。');
    plugin=installed();
    if(!plugin?.enabled||plugin.version!==entry.packageVersion) stop('请在 Codex 中启用 IdeaLoom。');
    checkInstalled();
  }
  // Never re-enable a healthy connection: enable clears outstanding jobs.
  let disconnected=false;
  if(state?.enabled && state.root===root){
    disconnected=previous?.status==='disconnected';
    if(disconnected && previous.removed && previous.saveMode==='automatic' && previous.id===key
        && previous.harness==='codex' && previous.scope==='harness' && previous.updatedAt) {
      const args=state.args;
      if(state.version!==1 || !Array.isArray(args) || args.length!==7 || args[0]!=='@global'
        || args[1]!==join(dir,'capture.sqlite') || args[4]!=='@plugin' || args[5]!==root
        || !/^[a-f0-9-]{36}$/.test(args[6]) || state.argsHash!==digest(JSON.stringify(args)))
        stop('原有授权记录无效。');
      // Never run the cached connector, web assets or enable (which resets jobs).
      if(!prior) check(root,'marketplace/plugins/idealoom/',p=>/\/(plugin\.json|hooks\/|scripts\/|runtime\/(?!web\/))/.test(p),true);
      if(action==='codex-reopen' && !consumeClick(dir,'codex',state.argsHash,previous.updatedAt)) return {needsConsent:true};
      return {...openViewer('resume',previous.updatedAt,state.argsHash),resumed:true};
    }
    if(previous?.saveMode!=='manual'
      && ['connected','captured','capturing','configured','organize_failed','error'].includes(previous?.status)) {
      return {...openViewer(),reused:true};
    }
  }
  if(state?.enabled && !disconnected) stop('已有启用记录但未能确认原连接，请检查图谱目录和插件状态，避免重置待处理对话。');
  if(action==='codex-reopen') return {needsConsent:true};
  if(prior) stop('请更新 Codex 插件后再启用。');
  checkInstalled();
  return viewer(invoke(join(root,'scripts/capture.mjs'),['enable'],{IDEALOOM_CODEX_BIN:cli}));
}
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await connect(process.argv[2]))); }
  catch(e){ console.log(JSON.stringify({error:e instanceof ConnectError?e.message:'无法读取本机配置或插件资源，请检查版本与权限。'})); }
}
