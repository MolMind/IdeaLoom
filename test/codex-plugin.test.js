import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildCodexPlugin } from '../scripts/build-codex-plugin.js';
import {coreDigest,coreFiles} from '../integrations/dsh-native/desktop-core.js';
import { pluginHooks } from '../src/codex-plugin-state.js';

const runtimeNames = ['src/viewer-capture.js', 'src/viewer-capture-store.js', 'src/viewer-plan.js', 'integrations/dsh-native/desktop-core.js', 'integrations/dsh-native/planner.js', 'integrations/dsh-native/snapshot.js',
  'src/codex-hooks.js', 'src/codex-runtime.js', 'src/recall.js', 'src/harness-connect.js', 'src/viewer-device.js',
  'src/loom-viewer-server.js', 'src/loom-viewer-launch.js', 'src/codex-plugin-state.js',
  'src/codex-plugin-runtime.js', 'public/snapshot.js'];
const kit = Object.fromEntries(runtimeNames.map(name => [name, readFileSync(new URL('../' + name, import.meta.url), 'utf8')]));
kit['package.json'] = JSON.stringify({ type: 'module' });
// Deliberately no web/index.html: tests never start a real detached viewer server.
kit['web/test-asset.txt'] = 'shared viewer asset';
const installer = Buffer.from('// shared completed installer bytes\n');
const build = () => buildCodexPlugin({ kit, installer });
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 10_000, ...options });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
};

async function fixture(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'idealoom-codex-plugin-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { files, archive } = await build();
  const archivePath = join(folder, 'plugin.tar.gz');
  writeFileSync(archivePath, archive);
  const root = join(folder, 'marketplace');
  mkdirSync(root);
  run('tar', ['-xzf', archivePath, '-C', root]);
  const plugin = join(root, 'plugins/idealoom');
  const codexHome = join(folder, 'codex');
  mkdirSync(codexHome);
  const hooksFile = join(codexHome, 'hooks.json');
  const originalHooks = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo existing"}]}]}}\n';
  writeFileSync(hooksFile, originalHooks);
  const fakeCodex = join(folder, 'fake-codex');
  writeFileSync(fakeCodex, `#!${process.execPath}
const fs = require('node:fs');
const input = fs.readFileSync(0, 'utf8');
const turn = JSON.parse(input.slice(input.indexOf('\\n\\n') + 2));
const output = process.argv[process.argv.indexOf('--output-last-message') + 1];
fs.appendFileSync(process.env.TEST_WORKER_CALLS, 'called\\n');
const fail = process.env.TEST_WORKER_FAIL;
if (fail && (fail !== 'once' || !fs.existsSync(process.env.TEST_WORKER_STARTED))) {
  fs.writeFileSync(process.env.TEST_WORKER_STARTED,'failed');
  const message = fail === 'limit' ? '429 quota exceeded' : 'stream disconnected';
  console.log(JSON.stringify({type:'turn.failed',error:{message:message+' private-fragment'}}));
  process.exit(1);
}
if (process.env.TEST_WORKER_USAGE === '1') {
  console.log(JSON.stringify({ type: 'turn.started' }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20, cached_input_tokens: 40 } }));
}
if (process.env.TEST_WORKER_BAD_JSON === '1') {
  fs.writeFileSync(output, 'fixture-private-model-fragment');
  process.exit(0);
}
if (process.env.TEST_WORKER_SLOW === '1') {
  fs.writeFileSync(process.env.TEST_WORKER_STARTED, 'started');
  const until = Date.now() + 700;
  while (Date.now() < until) {}
}
const topics = turn.user === '测试未出结果' || turn.user === '谢谢' ? [] : [{id:null,
  title:'审批决定', summary:turn.user, reason:'用户指定审批人',
  nodes:[{id:turn.turn,type:'决定',title:'审批人',detail:turn.user,confirmation:'confirmed',position:{x:0,y:0},
    source:{session:turn.session,turn:turn.turn,from:'user',quote:turn.user},evidence:[]}],
  removeNodes:[],moves:[],addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[]}];
fs.writeFileSync(output,JSON.stringify({topics,holds:[],clearHolds:[],overviewLinks:[],suggestions:topics.length ? [{
  topic:'审批决定',anchor:turn.turn,level:'explore',title:'审批人休假时试行代理审批',
  reason:'避免审批停滞',trial:'先用一份模拟申请核对权限。',basis:[]}] : []}));
`, { mode: 0o700 });
  const env = { ...process.env, CODEX_HOME: codexHome, IDEALOOM_PRIVATE_DIR: join(folder, 'private'),
    IDEALOOM_DATA_DIR: join(folder, 'display'), IDEALOOM_NO_OPEN: '1', IDEALOOM_CODEX_BIN: fakeCodex,
    PLUGIN_ROOT: plugin, PLUGIN_DATA: join(folder, 'plugin-data'), TEST_WORKER_CALLS: join(folder, 'worker-calls'),
    TEST_WORKER_STARTED: join(folder, 'worker-started') };
  const script = join(plugin, 'scripts/capture.mjs');
  const command = action => run(process.execPath, [script, action], { env });
  const statePath = join(env.IDEALOOM_PRIVATE_DIR, 'codex-plugin.json');
  const graph = () => JSON.parse(command('read'));
  const hooks = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8'));
  const emit = (event, turn = 'turn1', extra = {}) => run('/bin/sh', ['-c', hooks.hooks[event][0].hooks[0].command], {
    env, cwd: folder, input: JSON.stringify({ hook_event_name: event, session_id: 'session1', turn_id: turn,
      cwd: folder, prompt: '谢谢', last_assistant_message: '不客气', ...extra }),
  });
  const pluginState = await import(pathToFileURL(join(plugin, 'runtime/src/codex-plugin-state.js')).href);
  return { folder, root, plugin, files, archivePath, hooksFile, originalHooks, command, env, graph, emit, statePath, pluginState };
}

async function eventually(check) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise(done => setTimeout(done, 30));
  }
  assert.fail('模拟插件事件未得到预期自动化结果（非真实 Codex 验证）');
}

test('Codex 分发包可真实解压，manifest/marketplace 路径闭合且复用完整 kit 与 installer', async t => {
  const f = await fixture(t);
  const built = await build();
  assert.equal(built.archiveName, 'idealoom-codex-plugin.tar.gz');
  assert.deepEqual(built.archive, (await build()).archive);
  const listing = run('tar', ['-tzf', f.archivePath]).trim().split('\n');
  assert.deepEqual(new Set(listing), new Set(f.files.keys()));
  for (const [name, value] of f.files) assert.deepEqual(readFileSync(join(f.root, name)), value, name);
  const marketplace = JSON.parse(readFileSync(join(f.root, '.agents/plugins/marketplace.json'), 'utf8'));
  assert.equal(marketplace.name, 'idealoom-local');
  assert.equal(marketplace.plugins[0].source.path, './plugins/idealoom');
  assert.equal(marketplace.plugins[0].policy.installation, 'AVAILABLE');
  assert.equal(marketplace.plugins[0].policy.authentication, 'ON_INSTALL');
  const manifest = JSON.parse(readFileSync(join(f.plugin, 'plugin.json'), 'utf8'));
  assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(manifest.name, 'idealoom');
  assert.equal(manifest.version, '0.1.9');
  const overlay = manifest.extensions['com.openai'];
  assert.deepEqual(JSON.parse(readFileSync(join(f.plugin, overlay.hooks), 'utf8')), pluginHooks);
  assert.ok(existsSync(join(f.plugin, overlay.onboardingSkill)));
  for (const [name, value] of Object.entries(kit)) assert.equal(readFileSync(join(f.plugin, 'runtime', name), 'utf8'), value);
  assert.deepEqual(readFileSync(join(f.plugin, 'harness-connect.mjs')), installer);
  assert.equal(existsSync(f.statePath), false); // Building/extracting is never activation.
  assert.equal(readFileSync(f.hooksFile, 'utf8'), f.originalHooks);
});

test('拒绝不完整、未接线及路径穿越 kit，不能分发 manifest-only 假接入', async () => {
  await assert.rejects(buildCodexPlugin({ kit: {}, installer }), /缺少共享运行时/);
  await assert.rejects(buildCodexPlugin({ kit: { ...kit, 'src/viewer-capture.js': '// no integration' }, installer }), /尚未接入/);
  await assert.rejects(buildCodexPlugin({ kit: { ...kit, '../escape': 'bad' }, installer }), /不安全/);
  await assert.rejects(buildCodexPlugin({ kit, installer, version: 'not-a-version' }), /semver/);
});

test('插件显式启用仅写 IdeaLoom 配置，原生审查前仍待验证，拒绝借用和篡改状态', async t => {
  const f = await fixture(t);
  assert.equal(f.emit('UserPromptSubmit').trim(), '{}');
  assert.equal(existsSync(f.statePath), false);
  const configured = JSON.parse(f.command('enable'));
  assert.equal(configured.status, 'configured');
  assert.equal(configured.nativeHookTrust, 'not-verified');
  assert.equal(f.graph().snapshot.status, 'configured');
  const state = JSON.parse(readFileSync(f.statePath, 'utf8'));
  assert.equal(f.pluginState.hasCodexPluginCapture(state.args), true);
  assert.equal(f.pluginState.hasCodexPluginCapture([...state.args.slice(0, 3), 'other-model', ...state.args.slice(4)]), false);
  assert.equal(f.pluginState.hasCodexPluginCapture([...state.args.slice(0, 5), f.root, state.args[6]]), false);
  const outside = await import('../src/codex-plugin-state.js');
  assert.equal(outside.hasCodexPluginCapture(state.args), false, '未安装副本运行时不能借用启用记录');
  assert.equal(readFileSync(f.hooksFile, 'utf8'), f.originalHooks);
  assert.equal(existsSync(join(f.env.CODEX_HOME, 'config.toml')), false);
  assert.equal(existsSync(f.env.TEST_WORKER_CALLS), false);
  const hooksPath = join(f.plugin, 'hooks/hooks.json');
  writeFileSync(hooksPath, JSON.stringify({ hooks: { Stop: [] } }));
  assert.equal(f.pluginState.hasCodexPluginCapture(state.args), false);
  writeFileSync(hooksPath, JSON.stringify(pluginHooks));
  f.command('disable');
  assert.equal(f.pluginState.hasCodexPluginCapture(state.args), false);
  assert.equal(f.graph().snapshot.status, 'disconnected');
  f.emit('UserPromptSubmit'); f.emit('Stop');
  assert.equal(existsSync(f.env.TEST_WORKER_CALLS), false);
});

test('模拟原生双事件通过原有安全 worker 才转 connected，配对/边界/重放/停用生效', async t => {
  const f = await fixture(t);
  f.command('enable');
  f.emit('Stop', 'unpaired');
  await eventually(() => f.graph().snapshot.status === 'configured');
  f.emit('UserPromptSubmit', 'bad/turn'); f.emit('Stop', 'bad/turn');
  f.emit('UserPromptSubmit', 'oversize', { prompt: 'x'.repeat(2_000_001) }); f.emit('Stop', 'oversize');
  assert.equal(existsSync(f.env.TEST_WORKER_CALLS), false);
  f.emit('UserPromptSubmit');
  assert.equal(f.graph().snapshot.status, 'capturing');
  f.emit('Stop');
  await eventually(() => f.graph().snapshot.status === 'connected');
  assert.deepEqual(f.graph().topics, []); // Real no-save worker path, fake Codex executable.
  // Keep the reviewed plugin installed. Only the external planner changes.
  const name='integrations/dsh-native/planner.js';
  const flag=join(f.folder,'desktop-planner-ran');
  const release={...kit,[name]:kit[name].replace('async function planRetention(extract, graph, readTopic, job) {',
    'async function planRetention(extract, graph, readTopic, job) { (await import("node:fs")).writeFileSync('+JSON.stringify(flag)+',"ok");')};
  const folder=join(f.env.IDEALOOM_PRIVATE_DIR,'desktop-core-v1');
  const digest=coreDigest(file=>Buffer.from(release[file]));
  for(const file of coreFiles) {
    const target=join(folder,digest,file);
    mkdirSync(dirname(target),{recursive:true,mode:0o700});
    writeFileSync(target,release[file],{mode:0o600});
  }
  writeFileSync(join(folder,'codex.json'),JSON.stringify({abi:1,adapter:f.plugin,digest,build:7}),{mode:0o600});
  f.emit('UserPromptSubmit', 'decision', { prompt: '由财务主管审批' });
  f.emit('Stop', 'decision');
  await eventually(() => f.graph().topics.length === 1);
  assert.equal(readFileSync(flag,"utf8"),"ok");
  const saved = f.graph().topics[0];
  const topic = JSON.parse(run(process.execPath, [join(f.plugin, 'runtime/src/harness-connect.js'), 'read', 'codex', saved.id], { env: f.env }));
  assert.equal(topic.snapshot.canvas.nodes[0].source.quote, '由财务主管审批');
  assert.equal(topic.snapshot.suggestions[0].harness, 'codex');
  const recalled = JSON.parse(run(process.execPath, [join(f.plugin, 'runtime/src/harness-connect.js'), 'recall', 'codex', '-'],
    {env:f.env, input:JSON.stringify({query:saved.title})}));
  assert.equal(recalled.status, 'matched');
  assert.equal(recalled.topics[0].id, saved.id);
  assert.equal(recalled.topics[0].cards[0].source, undefined);
  assert.equal(recalled.topics[0].cards.find(c=>c.suggestion).suggestion.status,'pending');
  const calls = readFileSync(f.env.TEST_WORKER_CALLS, 'utf8');
  f.emit('UserPromptSubmit'); f.emit('Stop');
  f.command('disable');
  assert.equal(f.graph().topics.length, 1, '停用保留既有主题');
  f.emit('UserPromptSubmit', 'late'); f.emit('Stop', 'late');
  assert.equal(readFileSync(f.env.TEST_WORKER_CALLS, 'utf8'), calls);
  assert.equal(f.graph().snapshot.status, 'disconnected');
  assert.equal(readFileSync(f.hooksFile, 'utf8'), f.originalHooks);
});

test('模拟原生用量经插件 worker 入账，无须保存与无效 JSON 都计入且失败日志不含原文', async t => {
  const f = await fixture(t);
  f.env.TEST_WORKER_USAGE = '1';
  f.command('enable');
  f.emit('UserPromptSubmit', 'metered-no-save', {prompt:'测试未出结果'}); f.emit('Stop', 'metered-no-save');
  await eventually(() => f.graph().snapshot.status === 'connected');
  let graph = f.graph();
  assert.deepEqual(graph.topics, []);
  assert.equal(graph.snapshot.tokenUsage.totalTokens, 120);
  assert.equal(graph.snapshot.tokenUsage.inputTokens, 100);
  assert.equal(graph.snapshot.tokenUsage.cachedInputTokens, 40);
  assert.equal(graph.snapshot.tokenUsage.requests, 1);
  assert.equal(graph.snapshot.tokenUsage.unknownRequests, 0);
  f.env.TEST_WORKER_BAD_JSON = '1';
  f.emit('UserPromptSubmit', 'metered-invalid-json', {prompt:'测试未出结果'}); f.emit('Stop', 'metered-invalid-json');
  await eventually(() => f.graph().snapshot.status === 'organize_failed');
  graph = f.graph();
  assert.deepEqual(graph.topics, []);
  assert.equal(graph.snapshot.tokenUsage.totalTokens, 360, 'initial and corrected invalid outputs both retain their native usage');
  assert.equal(graph.snapshot.tokenUsage.requests, 3);
  const diagnostic = join(f.env.IDEALOOM_PRIVATE_DIR, 'capture.sqlite.log');
  await eventually(() => existsSync(diagnostic));
  const text = readFileSync(diagnostic, 'utf8');
  assert.match(text, /SyntaxError/);
  assert.doesNotMatch(text, /fixture-pr|Unexpected token|is not valid JSON/);
  f.command('disable');
});

test('停用使飞行中 worker 无法发布，重新启用不可复活旧 worker/事件', async t => {
  const f = await fixture(t);
  f.env.TEST_WORKER_SLOW = '1';
  f.command('enable');
  const old = JSON.parse(readFileSync(f.statePath, 'utf8')).args;
  f.emit('UserPromptSubmit', 'turn1', {prompt:'测试未出结果'}); f.emit('Stop');
  await eventually(() => existsSync(f.env.TEST_WORKER_STARTED));
  f.command('disable');
  f.command('enable');
  assert.equal(f.pluginState.hasCodexPluginCapture(old), false);
  const store = await import(pathToFileURL(join(f.plugin, 'runtime/src/viewer-capture-store.js')).href);
  const devices = await import(pathToFileURL(join(f.plugin, 'runtime/src/viewer-device.js')).href);
  const db = store.openCaptureStore(join(f.env.IDEALOOM_PRIVATE_DIR, 'capture.sqlite'));
  try { assert.equal(db.claim(devices.loomConnection('codex').id, 'old-job-probe'), undefined); }
  finally { db.close(); }
  // Wait for the known fake extraction to finish before inspecting and teardown.
  await new Promise(done => setTimeout(done, 1000));
  assert.equal(f.graph().snapshot.status, 'configured');
  assert.deepEqual(f.graph().topics, []);
  assert.equal(readFileSync(f.env.TEST_WORKER_CALLS, 'utf8'), 'called\n');
});

test('图谱移除连接后插件旧事件不再采集，显式重新启用才可恢复', async t => {
  const f = await fixture(t);
  f.command('enable');
  const store = await import(pathToFileURL(join(f.plugin, 'runtime/src/viewer-capture-store.js')).href);
  const db = store.openCaptureStore(join(f.env.IDEALOOM_PRIVATE_DIR, 'capture.sqlite'));
  try {
    const result = db.removeConnection(f.graph().snapshot.id, f.env.IDEALOOM_DATA_DIR);
    assert.equal(result.snapshot.removed, true);
    db.flush();
  } finally { db.close(); }
  f.emit('UserPromptSubmit'); f.emit('Stop');
  assert.equal(f.graph().snapshot.status, 'disconnected');
  assert.equal(existsSync(f.env.TEST_WORKER_CALLS), false);
  f.command('enable');
  assert.equal(f.graph().snapshot.status, 'configured');
  assert.equal(f.graph().snapshot.removed, undefined);
  const args = JSON.parse(readFileSync(f.statePath, 'utf8')).args;
  // Missing or replaced installed files revoke the worker's configuration proof.
  writeFileSync(join(f.plugin, 'plugin.json'), JSON.stringify({ name: 'replaced-plugin' }));
  assert.equal(f.pluginState.hasCodexPluginCapture(args), false);
});

test('legacy 用户 Hook 并存时拒绝静默叠加，不修改宿主配置', async t => {
  const f = await fixture(t);
  const legacy = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node /legacy/viewer-capture.js viewer-hook' }] }] } });
  writeFileSync(f.hooksFile, legacy);
  const result = spawnSync(process.execPath, [join(f.plugin, 'scripts/capture.mjs'), 'enable'], { env: f.env, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /legacy/);
  assert.equal(existsSync(f.statePath), false);
  assert.equal(readFileSync(f.hooksFile, 'utf8'), legacy);
});

test('全局采集遇到临时断流只重试一次，保留两次计量且只发布一次', async t => {
  const f = await fixture(t);
  f.env.TEST_WORKER_FAIL = 'once';
  f.env.TEST_WORKER_USAGE = '1';
  f.command('enable');
  f.emit('UserPromptSubmit', 'recover', { prompt:'指定小王负责审批' });
  f.emit('Stop', 'recover');
  await eventually(() => f.graph().snapshot.status === 'connected');
  const graph = f.graph();
  assert.equal(graph.topics.length, 1);
  assert.equal(graph.snapshot.tokenUsage.requests, 1);
  assert.equal(graph.snapshot.tokenUsage.unknownRequests, 1);
  assert.equal(readFileSync(f.env.TEST_WORKER_CALLS, 'utf8').trim().split('\n').length, 2);
  const log = readFileSync(join(f.env.IDEALOOM_PRIVATE_DIR, 'capture.sqlite.log'), 'utf8');
  assert.match(log, /retry plan CODEX_TRANSIENT turn=[a-f0-9]{12}/);
  assert.doesNotMatch(log, /private-fragment|小王|session1/);
  f.command('disable');
});

for (const [mode, reason, calls] of [['limit','CODEX_RATE_LIMIT',1],['persistent','CODEX_TRANSIENT',2]]) {
  test('全局采集失败按原因限制重试并脱敏记录 ' + mode, async t => {
    const f = await fixture(t);
    f.env.TEST_WORKER_FAIL = mode;
    f.command('enable');
    f.emit('UserPromptSubmit','failure',{prompt:'测试失败私有内容'});
    f.emit('Stop','failure');
    await eventually(() => f.graph().snapshot.status === 'organize_failed');
    const log = readFileSync(join(f.env.IDEALOOM_PRIVATE_DIR, 'capture.sqlite.log'), 'utf8');
    assert.ok(log.includes('failed plan ' + reason));
    assert.doesNotMatch(log,/private-fragment|私有内容|session1/);
    assert.equal(f.graph().snapshot.tokenUsage.unknownRequests,calls);
    assert.deepEqual(f.graph().topics,[]);
    f.command('disable');
  });
}
