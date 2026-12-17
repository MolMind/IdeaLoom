// Use Codex's own trust verdict and versioned user-config transaction.
// Only two enabled booleans are writable. Never construct a trust value.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const plugin = 'idealoom@idealoom-local';
const events = [['userPromptSubmit','user_prompt_submit'],['stop','stop']];

function matchingPair(result,root) {
  const entry = result?.data?.[0];
  if (result?.data?.length !== 1 || entry.errors?.length || !Array.isArray(entry.hooks)) throw Error('inspection');
  const hooks = entry.hooks.filter(h => h.pluginId === plugin);
  if (hooks.length !== 2 || entry.hooks.some(h => h.pluginId !== plugin && h.enabled &&
      /idealoom|viewer-capture\.js|codex-capture\.js/i.test(h.command ?? ''))) throw Error('duplicate');
  return events.map(([eventName, key]) => {
    const h = hooks.find(item => item.eventName === eventName);
    if (!h || h.key !== plugin + ':hooks/hooks.json:' + key + ':0:0' ||
        h.isManaged || typeof h.enabled !== 'boolean' ||
        h.sourcePath !== join(root,'hooks/hooks.json') || h.handlerType !== 'command' ||
        h.command !== 'node "' + join(root,'scripts/capture.mjs') + '" hook') throw Error('review');
    return h;
  });
}

export function trustedPair(result, root) {
  const hooks = matchingPair(result, root);
  if (hooks.some(h => h.trustStatus !== 'trusted')) throw Error('review');
  return hooks;
}

// A read-only verdict for the desktop UI. A local receipt and an approval
// answer different questions. Never infer approval from a cached trust hash.
export function approvalState(result, root) {
  const entry = result?.data?.[0];
  if (result?.data?.length === 1 && !entry?.errors?.length && Array.isArray(entry?.hooks)
    && !entry.hooks.some(h => h.pluginId === plugin)) return 'inactive';
  let pair;
  try { pair = matchingPair(result, root); } catch { return 'unavailable'; }
  if (pair.some(h => !h.trustStatus)) return 'unavailable';
  if (pair.some(h => h.trustStatus !== 'trusted')) return 'review';
  return pair.every(h => h.enabled) ? 'approved' : 'disabled';
}

export async function inspectApproval(cli, home, root) {
  return session(cli, home, async rpc =>
    approvalState(await rpc('hooks/list', {cwds:[home]}), root), 6000);
}

async function session(cli,home,work,timeout=15000) {
  const child = spawn(cli,['app-server','--listen','stdio://'],{
    cwd:home,env:{...process.env,CODEX_HOME:home},stdio:['pipe','pipe','ignore']
  });
  const timer = setTimeout(()=>child.kill(),timeout);
  child.on('error',()=>child.stdout.destroy());
  child.stdin.on('error',()=>child.kill());
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id = 0;
  const send = data => child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n');
  async function rpc(method,params) {
    send({id:++id,method,params});
    for (;;) {
      const line = await lines.next();
      if (line.done) throw Error('disconnected');
      const message = JSON.parse(line.value);
      if (message.id !== id) continue;
      if (message.error) throw Error('rpc');
      return message.result;
    }
  }
  try {
    await rpc('initialize',{clientInfo:{name:'idealoom_connect',version:'0.1.5'},capabilities:{experimentalApi:true}});
    send({method:'initialized'});
    return await work(rpc);
  } finally { clearTimeout(timer); child.stdin.end(); child.kill(); }
}

export async function restoreHooks(cli,home,root,authorize) {
  const inspect = async rpc => trustedPair(await rpc('hooks/list',{cwds:[home]}),root);
  await session(cli,home,async rpc=>{
    const {layers} = await rpc('config/read',{includeLayers:true});
    const user = layers.find(l=>l.name.type==='user' && !l.name.profile && l.name.file===join(home,'config.toml'));
    if (!user?.version) throw Error('config');
    const pair = await inspect(rpc);
    const edits = pair.filter(h=>!h.enabled).map(h=>({
      keyPath:'hooks.state.'+JSON.stringify(h.key)+'.enabled',value:true,mergeStrategy:'replace'
    }));
    if (!edits.length || !authorize()) throw Error('stale');
    const result = await rpc('config/batchWrite',{edits,expectedVersion:user.version,reloadUserConfig:true});
    if (result.status !== 'ok' || result.overriddenMetadata) throw Error('conflict');
  });
  // A separate native process must observe the persisted result.
  const after = await session(cli,home,inspect);
  if (!after.every(h=>h.enabled)) throw Error('disabled');
}
