// This code and its imports are from Connect's verified bundle, never the cache.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ensureViewer } from './marketplace/plugins/idealoom/runtime/src/loom-viewer-launch.js';
import { openCaptureStore } from './marketplace/plugins/idealoom/runtime/src/viewer-capture-store.js';
import { loomConnection } from './marketplace/plugins/idealoom/runtime/src/viewer-device.js';

const web = fileURLToPath(new URL('./marketplace/plugins/idealoom/runtime/web/',import.meta.url));
const directory = join(homedir(),'IdeaLoom');
const viewerUrl = await ensureViewer(directory,web);
if (process.argv[2] === 'resume') {
  const dir = join(homedir(),'.idealoom');
  const state = JSON.parse(readFileSync(join(dir,'codex-plugin.json'),'utf8'));
  if (!viewerUrl || !state.enabled || state.argsHash !== process.argv[4] || !process.argv[3]) throw Error('Activation changed');
  const store = openCaptureStore(join(dir,'capture.sqlite'));
  try {
    store.attach(loomConnection('codex'),directory,true,process.argv[3]);
    store.flush();
  } finally { store.close(); }
}
if (process.argv[2] === 'deepseek') {
  const dir = join(homedir(),'.idealoom');
  const state = JSON.parse(readFileSync(join(dir,'dsh-native-status.json'),'utf8'));
  if (!viewerUrl || state.installedAt !== process.argv[3] || String(state.pid) !== process.argv[4]
      || state.stage === 'stopped' || state.pending > 0) throw Error('DeepSeek changed');
  process.kill(state.pid,0);
  const store = openCaptureStore(join(dir,'capture.sqlite'));
  try {
    store.attach(loomConnection('deepseek-harness'),directory,true,process.argv[5] || undefined);
    store.flush();
  } finally { store.close(); }
}
console.log(JSON.stringify({viewerUrl}));
