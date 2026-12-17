// ABI 1. A hook may load only the immutable release published for its own
// adapter path. A standalone plugin always has its original, offline runtime.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const coreFiles = Object.freeze([
  'package.json', 'integrations/dsh-native/planner.js', 'integrations/dsh-native/snapshot.js',
  'public/snapshot.js', 'src/viewer-capture-store.js', 'src/harness-connect.js', 'src/viewer-device.js',
  'src/loom-viewer-server.js', 'src/loom-viewer-launch.js', 'src/recall.js'
]);
export function coreDigest(read) {
  const hash = createHash('sha256');
  for (const file of coreFiles) {
    const data = read(file);
    hash.update(file + ':' + data.length + ':').update(data);
  }
  return hash.digest('hex');
}
function checked(path,folder=false) {
  const s=statSync(path);
  if (realpathSync(path)!==path || s.uid!==process.getuid() || (s.mode & 0o022) ||
      (folder ? !s.isDirectory() : !s.isFile() || s.size>4000000)) throw Error('untrusted release');
  if (!folder) return readFileSync(path);
}

export function selectedRelease(privateDir,host,adapter) {
  if (!['codex','claude-code','grok-build','deepseek-harness'].includes(host)) return;
  const parent=join(privateDir,'desktop-core-v1');
  checked(parent,true);
  const record=JSON.parse(checked(join(parent,host+'.json')));
  if (record.abi!==1 || record.adapter!==adapter || !/^[a-f0-9]{64}$/.test(record.digest)) return;
  const root=join(parent,record.digest);
  checked(root,true);
  if (coreDigest(name=>checked(join(root,name)))!==record.digest) return;
  return {...record,root};
}

export async function desktopCore(privateDir,host,adapter) {
  try {
    const release=selectedRelease(privateDir,host,adapter);
    if(!release) return;
    const load=file=>import(pathToFileURL(join(release.root,file)).href);
    const [planner,store]=await Promise.all([
      load('integrations/dsh-native/planner.js'),load('src/viewer-capture-store.js')
    ]);
    if(typeof planner.planRetention!=='function'||typeof store.openCaptureStore!=='function') return;
    return {planRetention:planner.planRetention,openCaptureStore:store.openCaptureStore,
      connector:join(release.root,'src/harness-connect.js'),digest:release.digest};
  } catch { /* No matching desktop release or failed integrity check. Use the packaged fallback. */ }
}
