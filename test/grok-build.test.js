import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findHarnessGuide } from '../resources/harness-catalog.js';
import { loomConnection } from '../src/viewer-device.js';
import { shellWord } from '../src/codex-hooks.js';
import { openCaptureStore } from '../src/viewer-capture-store.js';

const script = fileURLToPath(new URL('../integrations/grok-build/capture.js', import.meta.url));
const json = path => JSON.parse(readFileSync(path, 'utf8'));

function client(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "loom grok's test-"));
  t.after(() => rmSync(home, {recursive:true,force:true}));
  const grok = join(home, 'grok');
  const env = { HOME: home, PATH: process.env.PATH, IDEALOOM_GROK_BIN: grok,
    IDEALOOM_NO_OPEN: '1', TMPDIR: home, TEST_LOG: join(home,'calls') };
  const desktop = join(home,'.cursor/hooks.json');
  const tui = join(home,'.grok/hooks/idealoom.json');
  const desktopPlugin = join(home,'.cursor/plugins/local/idealoom');
  const tuiPlugin = join(home,'.grok/plugins/idealoom');
  const pluginHooks = (dir = desktopPlugin) => json(join(dir, 'hooks/hooks.json')).hooks;
  const state = join(home,'.idealoom/grok-build.json');
  const database = join(home,'.idealoom/capture.sqlite');
  mkdirSync(join(home,'.cursor'));
  writeFileSync(grok, '#!'+process.execPath+'\n'+`
    const fs = require('node:fs'), args = process.argv.slice(2);
    if (args[0] === '--help') {
      console.log('Grok Build TUI --prompt-file --json-schema --output-format --max-turns --tools --deny --no-memory --no-subagents --disable-web-search --permission-mode');
      process.exit(0);
    }
    const input = fs.readFileSync(args[args.indexOf('--prompt-file')+1], 'utf8');
    const job = JSON.parse(input.slice(input.indexOf('\\n\\n')+2));
    if (process.env.IDEALOOM_GROK_AUXILIARY !== '1' || !args.includes('--deny') ||
      args.includes('--always-approve') || args.join(' ').includes(job.user) || job.assistant !== '最终回复') process.exit(2);
    fs.appendFileSync(process.env.TEST_LOG,job.turn+'\\n');
    if (job.turn === 'fail') {console.error('private text');process.exit(1)}
    if (job.turn === 'slow') { const end=Date.now()+800;while(Date.now()<end){} }
    const topic = {id:null,title:'预约试行',summary:job.user,reason:'用户决定',
      nodes:[{id:'decide',type:'决定',title:'预约',detail:job.user,confirmation:'confirmed',
        position:{x:0,y:0},source:{session:job.session,turn:job.turn,from:'user',quote:job.user},evidence:[]}],
      removeNodes:[],moves:[],addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[]};
    console.log(JSON.stringify({stopReason:'end_turn',text:JSON.stringify({
      topics:[topic],holds:[],clearHolds:[],overviewLinks:[],suggestions:[]}),
      usage:{input_tokens:5,cache_read_input_tokens:2,output_tokens:3,total_tokens:10}}));
  `,{mode:0o700});
  function run(args, success = true) {
    const child = spawnSync(process.execPath,[script,...args],{cwd:home,env,encoding:'utf8',timeout:10000});
    if (!success) { assert.notEqual(child.status,0); return child.stderr; }
    assert.equal(child.status,0,child.stderr);
    return JSON.parse(child.stdout);
  }
  function hook(command, event, extra = {}) {
    const child = spawnSync('/bin/sh',['-c',command],{cwd:home,env:{...env,...extra},input:JSON.stringify(event),encoding:'utf8',timeout:10000});
    assert.equal(child.status,0,child.stderr);
    assert.equal(child.stdout.trim(),'{"continue":true}');
    assert.doesNotMatch(child.stderr,/private text|最终回复/);
  }
  function query(sql) {
    // The isolated worker can still be opening the WAL during a receipt poll.
    const db = new DatabaseSync(database,{readOnly:true,timeout:1000});
    try { return db.prepare(sql).all(); } finally { db.close(); }
  }
  const records = () => query('SELECT snapshot FROM projects').map(row=>JSON.parse(row.snapshot));
  const receipt = () => records().find(row=>row.scope==='harness');
  const calls = () => existsSync(env.TEST_LOG) ? readFileSync(env.TEST_LOG,'utf8').trim().split('\n') : [];
  return {home,run,hook,desktop,tui,desktopPlugin,tuiPlugin,pluginHooks,state,database,records,receipt,calls,query,env};
}

async function waitFor(predicate) {
  for (let i=0; i<150; i++) {
    if (predicate()) return;
    await delay(50);
  }
  assert.fail('Timed out waiting for isolated Grok worker');
}

test('only exact Cursor/Grok Build host identities select the preview', () => {
  for (const name of ['Cursor','Grok Build','Grok Build TUI','Cursor IDE']) {
    assert.equal(findHarnessGuide(name).id,'grok-build');
    assert.equal(findHarnessGuide(name).requiresPreviewConsent,true);
  }
  for (const model of ['Grok','Grok 4.7','Grok Build model','xAI']) assert.equal(findHarnessGuide(model),null);
});

test('desktop plugin leaves user hooks intact, waits for both events, verifies a real queue claim, deduplicates and removes only its own commands', async t => {
  const c = client(t);
  const original = {version:1,hooks:{stop:[{command:'echo existing'}],beforeShellExecution:[{command:'echo second'}]}};
  writeFileSync(c.desktop,JSON.stringify(original));
  assert.equal(c.run(['inspect']).enabled,false);
  assert.equal(existsSync(c.database),false);
  assert.equal(c.run(['enable','desktop']).status,'configured');
  const hooks = c.pluginHooks();
  assert.equal(json(join(c.desktopPlugin,'.cursor-plugin/plugin.json')).name,'idealoom');
  assert.deepEqual(Object.keys(hooks), ['beforeSubmitPrompt','afterAgentResponse','stop']);
  assert.equal(readFileSync(c.desktop,'utf8'), JSON.stringify(original));
  const submit = (name, fields={}, extra) => c.hook(hooks[name].at(-1).command,
    {hook_event_name:name,conversation_id:'one',generation_id:'g1',...fields},extra);
  const start = () => submit('beforeSubmitPrompt',{prompt:'周六试行分时预约'});
  start();
  assert.equal(c.run(['enable','desktop']).reused,true);
  assert.deepEqual(c.pluginHooks(),hooks);
  assert.match(c.run(['enable','tui'],false),/停用/);
  const store = openCaptureStore(c.database);
  try { store.publishGraph(c.receipt().id,[]); } finally { store.close(); }
  assert.equal(c.receipt().status,'capturing');
  submit('afterAgentResponse',{text:'wrong',generation_id:'other'});
  submit('stop',{status:'completed'});
  assert.deepEqual(c.calls(),[]);
  submit('afterAgentResponse',{text:'最终回复'});
  await waitFor(()=>c.receipt().status==='connected');
  assert.equal(c.receipt().tokenUsage.totalTokens,10);
  const topic = c.records().find(r=>r.scope==='topic');
  assert.equal(topic.canvas.nodes[0].source.quote,'周六试行分时预约');
  assert.equal(topic.harness,'grok-build');
  start();
  submit('afterAgentResponse',{text:'最终回复'});
  submit('stop',{status:'completed'});
  for (const status of ['aborted','error']) {
    submit('beforeSubmitPrompt',{prompt:'忽略',generation_id:status});
    submit('afterAgentResponse',{text:'忽略',generation_id:status});
    submit('stop',{status,generation_id:status});
  }
  submit('beforeSubmitPrompt',{prompt:'忽略',generation_id:'nested'},{IDEALOOM_GROK_AUXILIARY:'1'});
  assert.equal(c.query('SELECT * FROM turns').length,3);
  assert.ok(c.query('SELECT * FROM turns').every(r=>r.completed===1 && r.prompt===null && r.answer===null));
  assert.deepEqual(c.calls(),['g1']);
  assert.equal(c.run(['disable']).status,'disconnected');
  assert.deepEqual(json(c.desktop),original);
  assert.equal(existsSync(c.desktopPlugin),false);
  assert.equal(c.receipt().status,'disconnected');
  assert.equal(c.records().length,2);
  submit('beforeSubmitPrompt',{prompt:'忽略',generation_id:'late'});
  assert.equal(c.query('SELECT * FROM turns').length,3);
});

test('TUI requires matching promptId, stops on CLI errors, ignores nested sessions and preserves other hooks', async t => {
  const c = client(t);
  assert.equal(c.run(['enable','tui']).surface,'tui');
  assert.equal(existsSync(c.desktop),false);
  assert.equal(existsSync(c.tui),false);
  assert.equal(json(join(c.tuiPlugin,'plugin.json')).name,'idealoom');
  const hooks = c.pluginHooks(c.tuiPlugin);
  const send = (name,fields={}) => c.hook(hooks[name].at(-1).hooks[0].command,{
    sessionId:'one',promptId:'fail',hookEventName:name==='Stop'?'stop':'user_prompt_submit',...fields});
  send('UserPromptSubmit',{prompt:'不应采集',promptId:null});
  send('UserPromptSubmit',{prompt:'不应采集',subagentType:'test'});
  assert.equal(c.query('SELECT * FROM turns').length,0);
  send('UserPromptSubmit',{prompt:'周六试行分时预约'});
  send('Stop',{lastAssistantMessage:'最终回复',promptId:'other'});
  assert.deepEqual(c.calls(),[]);
  send('Stop',{lastAssistantMessage:'最终回复'});
  await waitFor(()=>c.receipt().status==='organize_failed');
  assert.doesNotMatch(readFileSync(c.database+'.log','utf8'),/private text|周六|最终回复/);
  send('UserPromptSubmit',{prompt:'周六试行分时预约',promptId:'ok'});
  send('Stop',{lastAssistantMessage:'最终回复',promptId:'ok'});
  await waitFor(()=>c.receipt().status==='connected');
  assert.deepEqual(c.calls(),['fail','ok']);
  c.run(['disable']);
  assert.equal(existsSync(c.tui),false);
  assert.equal(existsSync(c.tuiPlugin),false);
});

test('disconnect revokes a running Grok job before it can publish', async t => {
  const c=client(t);
  c.run(['enable','desktop']);
  const hooks=c.pluginHooks();
  for (const name of ['beforeSubmitPrompt','afterAgentResponse','stop']) {
    c.hook(hooks[name][0].command,{hook_event_name:name,conversation_id:'one',generation_id:'slow',
      prompt:'周六试行分时预约',text:'最终回复',status:'completed'});
  }
  await waitFor(()=>c.calls().length);
  c.run(['disable']);
  await delay(1100);
  assert.equal(c.receipt().status,'disconnected');
  assert.equal(c.records().length,1);
  assert.equal(c.query('SELECT prompt FROM turns')[0].prompt,null);
});

test('invalid hook config and incompatible CLI fail before setup', t => {
  const c=client(t);
  writeFileSync(c.desktop,'{"version":2}');
  assert.match(c.run(['enable','desktop'],false),/不兼容/);
  assert.equal(json(c.desktop).version,2);
  c.env.IDEALOOM_GROK_BIN = join(c.home,'missing');
  assert.match(c.run(['enable','tui'],false),/CLI/);
  assert.equal(existsSync(c.database),false);
  assert.equal(existsSync(c.tui),false);
});

function legacyClient(t) {
  const c = client(t);
  const state = { enabled:true, surface:'desktop', directory:join(c.home,'IdeaLoom'),
    node:process.execPath, script:join(c.home,'old/integrations/grok-build/capture.js'), activation:'previous' };
  const priv = join(c.home,'.idealoom');
  mkdirSync(priv);
  writeFileSync(c.state,JSON.stringify(state));
  const command = [state.node,state.script,'hook',priv,state.activation].map(shellWord).join(' ');
  const hooks = Object.fromEntries(['beforeSubmitPrompt','afterAgentResponse','stop'].map(name=>[name,[{command}]]));
  hooks.stop.push({command:'echo preserve'});
  writeFileSync(c.desktop,JSON.stringify({version:1,hooks}));
  return c;
}

test('legacy migration is opt-in and removes only the exact old handlers', t => {
  const c = legacyClient(t);
  const before = readFileSync(c.desktop,'utf8');
  assert.match(c.run(['enable','desktop'],false),/--migrate/);
  assert.equal(readFileSync(c.desktop,'utf8'),before);
  assert.equal(existsSync(c.desktopPlugin),false);
  assert.equal(c.run(['enable','desktop','--migrate']).delivery,'plugin');
  assert.deepEqual(json(c.desktop),{version:1,hooks:{stop:[{command:'echo preserve'}]}});
  assert.equal(c.run(['inspect']).enabled,true);
  assert.notEqual(json(c.state).activation,'previous');
  assert.equal(c.run(['enable','desktop']).reused,true);
  const extra=join(c.desktopPlugin,'local-notes');
  writeFileSync(extra,'keep');
  c.run(['disable']);
  assert.equal(readFileSync(extra,'utf8'),'keep');
  assert.equal(existsSync(join(c.desktopPlugin,'hooks/hooks.json')),false);
});

test('conflicting plugin or incomplete legacy hooks never get overwritten during migration', t => {
  const c = legacyClient(t);
  const before = readFileSync(c.desktop,'utf8');
  mkdirSync(c.desktopPlugin,{recursive:true});
  const other=join(c.desktopPlugin,'plugin.json');
  writeFileSync(other,'unrelated');
  assert.match(c.run(['enable','desktop','--migrate'],false),/插件目录/);
  assert.equal(readFileSync(other,'utf8'),'unrelated');
  assert.equal(readFileSync(c.desktop,'utf8'),before);
  const stale=json(c.desktop);
  delete stale.hooks.stop;
  writeFileSync(c.desktop,JSON.stringify(stale));
  assert.match(c.run(['enable','desktop','--migrate'],false),/Hook 已变化/);
  assert.equal(json(c.state).activation,'previous');
});

test('failed attachment rolls back the plugin and the exact original user configuration', t => {
  const c=legacyClient(t);
  const before=readFileSync(c.desktop,'utf8');
  const store=openCaptureStore(c.database);
  try {
    const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
    const connection = digest(['loom',digest([hostname(),c.home]),'grok-build']);
    store.attach({...loomConnection('grok-build'),id:connection},join(c.home,'another'));
  } finally { store.close(); }
  assert.match(c.run(['enable','desktop','--migrate'],false),/目录/);
  assert.equal(readFileSync(c.desktop,'utf8'),before);
  assert.equal(existsSync(c.desktopPlugin),false);
  assert.equal(json(c.state).activation,'previous');
});

test('plugin removal or edits revoke capture without overriding the user', t => {
  const c=client(t);
  c.run(['enable','desktop']);
  const command=c.pluginHooks().beforeSubmitPrompt[0].command;
  const manifest=join(c.desktopPlugin,'.cursor-plugin/plugin.json');
  writeFileSync(manifest,'{}');
  assert.equal(c.run(['inspect']).enabled,false);
  c.hook(command,{hook_event_name:'beforeSubmitPrompt',conversation_id:'one',generation_id:'muted',prompt:'ignore'});
  assert.equal(c.query('SELECT * FROM turns').length,0);
  assert.match(c.run(['disable'],false),/插件目录/);
  assert.equal(json(c.state).enabled,false);
  assert.equal(readFileSync(manifest,'utf8'),'{}');
});
