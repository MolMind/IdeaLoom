// Share the bundled publisher and Codex client. Approval checks never open the store.
import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {unpackRegularFiles} from './package-files.mjs';
import {maintain,effectiveVersions,maintenanceLock} from './maintenance.mjs';
import * as core from '../Helpers/Adapter.app/Contents/Resources/marketplace/plugins/idealoom/runtime/integrations/dsh-native/desktop-core.js';
import {inspectVersions} from './plugin-versions.mjs';
import {loomConnection} from '../Helpers/Adapter.app/Contents/Resources/marketplace/plugins/idealoom/runtime/src/viewer-device.js';
import {inspectApproval} from '../Helpers/Adapter.app/Contents/Resources/restore-hooks.mjs';
import {openCaptureStore, suggestionSettings} from '../Helpers/Adapter.app/Contents/Resources/marketplace/plugins/idealoom/runtime/src/viewer-capture-store.js';

const directory = join(homedir(), 'IdeaLoom');
const database = join(homedir(), '.idealoom', 'capture.sqlite');
try {
  const request = JSON.parse(readFileSync(0, 'utf8'));
  if (['plugin-versions','maintain'].includes(request.action)) {
    const versions = JSON.parse(readFileSync(new URL('./plugin-versions.json',import.meta.url)));
    const resources=fileURLToPath(new URL('../Helpers/Adapter.app/Contents/Resources',import.meta.url));
    const result=request.action==='maintain' ? maintain({home:homedir(),id:request.host,resources,index:versions,core,unpack:unpackRegularFiles,build:request.build,deepSeekRunning:request.deepSeekRunning!==false}) : undefined;
    console.log(JSON.stringify({result,versions:effectiveVersions(homedir(),versions,core,inspectVersions(homedir(),versions))}));
  } else if (request.action === 'disconnect') {
    const connection=loomConnection(request.host);
    if(!['codex','claude-code','deepseek-harness','grok-build'].includes(request.host) ||
        request.id!==connection.id || !existsSync(database)) throw Error('invalid connection');
    const lock=maintenanceLock(join(homedir(),'.idealoom'));
    try {
      const store=openCaptureStore(database);
      try {
        const result=store.removeConnection(connection.id,directory);
        store.flush(directory);
        console.log(JSON.stringify({removed:result?.snapshot?.removed===true}));
      } finally {store.close();}
    } finally {lock.close();}
  } else if (request.action === 'codex-status') {
    const home = join(homedir(), '.codex');
    const activation = join(homedir(), '.idealoom', 'codex-plugin.json');
    const cli = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
    const state = JSON.parse(readFileSync(activation, 'utf8'));
    const approval = state.enabled !== true ? 'inactive'
      : typeof state.root !== 'string' || !state.root.startsWith(join(home, 'plugins/cache/idealoom-local/idealoom/'))
        ? 'unavailable' : await inspectApproval(cli, home, state.root);
    console.log(JSON.stringify({approval}));
  } else if (request.action === 'settings') {
    const update = request.enabled === undefined ? undefined : {enabled:request.enabled,version:request.version};
    const result = !update && !existsSync(database) ? {enabled:true,version:0}
      : suggestionSettings(database,directory,update);
    console.log(JSON.stringify(result));
  } else {
    const store = openCaptureStore(database);
    try {
      const topic = store.editTopic(request.id,directory,request.revision,request.action,request.title);
      store.flush(directory);
      console.log(JSON.stringify({id:topic.id,revision:topic.revision}));
    } finally { store.close(); }
  }
} catch (error) {
  console.log(JSON.stringify({error:error.status ? error.message : '写入失败，请检查本机图谱。'}));
  process.exitCode=1;
}
