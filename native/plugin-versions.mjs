// Compare data only. Never import or run a file from the installed plugin.
import { createHash } from 'node:crypto';
import { existsSync, statSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, dirname, sep } from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const valid = v => typeof v === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v);

export function fileReader(directory) {
  const root = realpathSync(directory);
  return name => {
    const file = realpathSync(join(root,name));
    const info = statSync(file);
    if (!file.startsWith(root+sep) || !info.isFile() || info.size>8_000_000) throw Error('invalid file');
    return readFileSync(file);
  };
}

export function adapterInfo(id,read) {
  const codex = id==='codex', deep = id==='deepseek-harness';
  const pkg = JSON.parse(read(codex ? 'plugin.json':'package.json'));
  if (!valid(pkg.version)) throw Error('unknown version');
  // The DeepSeek launcher contains an embedded JSON file map and the web UI.
  // Compare the actual modules, not the changing web assets or kit build id.
  let kit;
  if (deep) {
    const line = read('runtime/harness-connect.mjs').toString().split('\n').find(l=>l.startsWith('const files = '));
    kit = JSON.parse(line.slice('const files = '.length,-1));
  }
  const core = name => deep ? kit[name] : read((codex?'runtime/':'')+name);
  const planner = digest(deep?read('planner.js'):core('integrations/dsh-native/planner.js'));
  const store = digest(core('src/viewer-capture-store.js'));
  const snapshot = digest(core('integrations/dsh-native/snapshot.js'));
  const files = deep ? [read('index.js')]
    : codex ? [read('hooks/hooks.json'),read('scripts/capture.mjs'),core('src/codex-plugin-runtime.js'),core('src/viewer-plan.js')]
    : [read('integrations/'+id+'/capture.js'),read('integrations/'+id+'/runtime.js')];
  if(!deep)files.push(core('src/viewer-capture.js'));
  // Releases predating the desktop ABI have no loader.
  if (compareVersion(pkg.version, {codex:'0.1.9','deepseek-harness':'1.0.11','grok-build':'0.2.1','claude-code':'0.1.1'}[id])>=0)
    files.push(deep?read('desktop-core.js'):core('integrations/dsh-native/desktop-core.js'));
  const capture = digest(JSON.stringify(files.map(digest)));
  return {version:pkg.version,name:pkg.name,planner,store,snapshot,capture};
}

export function location(id,home,expected) {
  const folder=join(home,'.idealoom');
  if (id==='deepseek-harness') {
    const root=join(home,'.dsh/profiles/desktop/node_modules',expected.name);
    return existsSync(root) ? root : null;
  }
  const state=join(folder,id==='codex'?'codex-plugin.json':id+'.json');
  if(!existsSync(state))return null;
  const record=JSON.parse(fileReader(folder)(id==='codex'?'codex-plugin.json':id+'.json'));
  if(record.enabled!==true)return null;
  if(id==='codex') {
    const parent=join(home,'.codex/plugins/cache/idealoom-local/idealoom');
    if(dirname(record.root)!==parent || realpathSync(record.root)!==record.root) throw Error('unexpected plugin path');
    return record.root;
  }
  const root=resolve(dirname(record.script),'../..');
  if (join(root,'integrations',id,'capture.js')!==record.script || root===sep) throw Error('unexpected adapter path');
  return root;
}

export function compareVersion(a,b) {
  return a.split('.').map((n,i)=>Number(n)-Number(b.split('.')[i])).find(n=>n!==0)??0;
}

export function compareAdapter(expected,actual) {
  if(expected.name!==actual.name || !valid(actual.version)) throw Error('unexpected package');
  const installed=actual.version,target=expected.version;
  const changes=['planner','store','snapshot','capture'].filter(key=>actual[key]!==expected[key]);
  const difference=compareVersion(installed,target);
  // A matching adapter fingerprint is required even within the supported ABI.
  const compatible=expected.abi===1 && valid(expected.minimumAdapter) &&
    compareVersion(installed,expected.minimumAdapter)>=0 && !changes.includes('capture');
  const status=difference>0?'newer':difference<0 && !compatible?'older':changes.length?'different':'current';
  return {installed,target,status,changes};
}

export function inspectVersions(home,index) {
  const result={};
  for(const [id,expected] of Object.entries(index)) {
    try {
      const root=location(id,home,expected);
      if(root)result[id]=compareAdapter(expected,adapterInfo(id,fileReader(root)));
    } catch {result[id]={status:'unknown',target:expected.version,changes:[]};}
  }
  return result;
}
