import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktopCore } from '../dsh-native/desktop-core.js';
import { planRetention } from '../dsh-native/planner.js';
import { shellWord } from '../../src/codex-hooks.js';
import { readEvent } from '../../src/codex-runtime.js';
import { openCaptureStore } from '../../src/viewer-capture-store.js';
import { runCaptureWorker } from '../../src/viewer-capture.js';
import { loomConnection } from '../../src/viewer-device.js';
import { ensureViewer, openViewer } from '../../src/loom-viewer-launch.js';
import { events, hasPlugin, installPlugin, removePlugin } from './plugin.js';
import { captureEvent, extract, grokPath } from './runtime.js';

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), '../..');
const connection = loomConnection('grok-build');
const [action, arg, activation] = process.argv.slice(2);
const background = action === 'hook' || action === 'worker';
const privateDir = resolve((background ? arg : process.env.IDEALOOM_PRIVATE_DIR) ?? join(homedir(), '.idealoom'));
const database = join(privateDir, 'capture.sqlite');
const stateFile = join(privateDir, 'grok-build.json');
const configFile = surface => surface === 'desktop' ? join(homedir(), '.cursor/hooks.json')
  : join(homedir(), '.grok/hooks/idealoom.json');
function read(path) {
  try {
    if (!lstatSync(path).isFile()) throw new Error('配置不是普通文件。');
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function write(path, value, original) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    if (value !== undefined) writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (read(path) !== original) throw new Error('配置已经改变，请重新检查。');
    if (value === undefined) rmSync(path, { force: true });
    else renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}

function configuration(surface) {
  if (!Object.hasOwn(events, surface)) throw new Error('请选择 desktop 或 tui。');
  const path = configFile(surface);
  const raw = read(path);
  const config = raw === undefined ? {} : JSON.parse(raw);
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  if (!object(config) || ('hooks' in config && !object(config.hooks)) ||
      (surface === 'desktop' && 'version' in config && config.version !== 1)) {
    throw new Error('Hook 配置格式不兼容。');
  }
  const hooks = config.hooks ??= {};
  for (const name of events[surface]) {
    if (name in hooks && !Array.isArray(hooks[name])) throw new Error('Hook 事件格式不兼容。');
  }
  return { path, raw, config, hooks };
}

function command(state) {
  return [state.node, state.script, 'hook', privateDir, state.activation].map(shellWord).join(' ');
}

function installed(state, hooks) {
  const expected = command(state);
  return events[state.surface].every(name => hooks[name]?.some(item => state.surface === 'desktop'
    ? item?.command === expected
    : item?.hooks?.some(handler => handler?.command === expected)));
}

function active(state) {
  try {
    const latest = JSON.parse(read(stateFile));
    return state.enabled && state.script === script && state.activation === latest.activation && latest.enabled &&
      (state.delivery === 'plugin' ? hasPlugin(state, command) : installed(state, configuration(state.surface).hooks));
  } catch { return false; }
}

function removeCommands(state, hooks) {
  const expected = command(state);
  for (const name of events[state.surface]) {
    if (!hooks[name]) continue;
    hooks[name] = hooks[name].flatMap(item => {
      if (state.surface === 'desktop') return item?.command === expected ? [] : [item];
      if (!Array.isArray(item?.hooks) || !item.hooks.some(h => h?.command === expected)) return [item];
      const keep = item.hooks.filter(h => h?.command !== expected);
      return keep.length ? [{ ...item, hooks: keep }] : [];
    });
    if (!hooks[name].length) delete hooks[name];
  }
}

async function configure() {
  if (!['darwin', 'linux'].includes(process.platform) || Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Grok Build 接入需要 macOS / Linux 和 Node.js 24+。');
  }
  const original = read(stateFile);
  const previous = original === undefined ? null : JSON.parse(original);
  const directory = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
  const nested = relative(directory, privateDir);
  if (!(nested === '..' || nested.startsWith('..' + sep) || isAbsolute(nested))) throw new Error('图谱目录不能包含私有队列。');
  const receipt = join(directory, 'loom-' + connection.id + '.json');
  const existing = read(receipt);
  const snapshot = existing && JSON.parse(existing);
  const enabled = previous?.enabled && active(previous) && previous.directory === directory
    && snapshot?.id === connection.id && !snapshot.removed && snapshot.saveMode === 'automatic'
    && ['configured', 'capturing', 'captured', 'connected', 'organize_failed', 'error'].includes(snapshot.status);
  if (action === 'inspect') {
    return { enabled: Boolean(enabled), surface: previous?.surface, delivery: previous && (previous.delivery ?? 'hooks'), status: enabled ? snapshot.status : 'disconnected' };
  }
  if (action === 'disable') {
    if (!previous) return { status: 'disconnected' };
    // Revoke before touching the native file, even if the user has edited it.
    write(stateFile, { ...previous, enabled: false }, original);
    const store = openCaptureStore(database);
    try { store.detach(connection.id); store.flush(); } finally { store.close(); }
    if (previous.delivery === 'plugin') {
      removePlugin(previous, command);
      return { status: 'disconnected' };
    }
    const { path, raw, config, hooks } = configuration(previous.surface);
    if (raw !== undefined) {
      removeCommands(previous, hooks);
      const empty = Object.keys(hooks).length === 0 && Object.keys(config).every(k => ['version', 'hooks'].includes(k));
      write(path, empty && previous.created ? undefined : config, raw);
    }
    return { status: 'disconnected' };
  }
  if (action !== 'enable' || !Object.hasOwn(events, arg) || (activation && activation !== '--migrate')) {
    throw new Error('用法：node integrations/grok-build/capture.js inspect | enable desktop [--migrate] | enable tui [--migrate] | disable');
  }
  const migrate = previous?.enabled && previous.delivery !== 'plugin';
  if (previous?.enabled && (previous.surface !== arg || previous.directory !== directory)) {
    throw new Error('请先停用原 Grok Build 接入，再切换客户端或安装位置。');
  }
  if (previous?.enabled && (migrate || previous.script !== script) && activation !== '--migrate') {
    throw new Error('请核对原接入来源，获准后使用 --migrate 迁移到本地插件。');
  }
  const web = join(privateDir, 'viewer-web');
  const prepareViewer = async () => {
    if (existsSync(join(root, 'web/index.html'))) {
      cpSync(join(root, 'web'), web, { recursive: true });
      cpSync(join(root, 'harness-connect.mjs'), join(web, 'harness-connect.mjs'));
    }
    return ensureViewer(directory, web);
  };
  let viewerUrl;
  const reuse = enabled && !migrate;
  if (!reuse) {
    const grok = grokPath();
    const { path, raw, config, hooks } = configuration(arg);
    if (migrate) {
      if (!installed(previous, hooks)) throw new Error('原有 Hook 已变化，请核对后再迁移。');
      removeCommands(previous, hooks);
    }
    if (/\/grok-build\/capture\.js|idealoom-grok-build/i.test(JSON.stringify(hooks))) {
      throw new Error('存在其他 IdeaLoom Grok Build Hook，请先核实来源。');
    }
    const state = { enabled: true, delivery: 'plugin', surface: arg, script, node: process.execPath,
      grok, directory, activation: randomUUID() };
    // Only change the old user file for an explicitly approved migration.
    const empty = !Object.keys(hooks).length && Object.keys(config).every(k => ['version', 'hooks'].includes(k));
    const replacement = empty && previous?.created ? undefined : JSON.stringify(config, null, 2) + '\n';
    viewerUrl = await prepareViewer();
    const store = openCaptureStore(database);
    try {
      const undo = installPlugin(state, previous, command, write);
      let migrated = false;
      try {
        if (migrate) {
          write(path, replacement, raw);
          migrated = true;
        }
        // Do not detach during an upgrade. Keep topics and pending idea holds.
        store.attach(connection, directory, true);
        store.flush();
        write(stateFile, state, original);
      } catch (error) {
        try { if (migrated && read(path) === replacement) write(path, raw, replacement); }
        finally { undo(); }
        throw error;
      }
    } finally { store.close(); }
  } else viewerUrl = await prepareViewer();
  if (viewerUrl && process.env.IDEALOOM_NO_OPEN !== '1') openViewer(viewerUrl);
  return { status: reuse ? snapshot.status : 'configured', surface: arg, delivery: 'plugin', reused: Boolean(reuse),
    viewerUrl, message: '请重新加载 Grok Build，在新对话中验证 IdeaLoom 插件。' };
}

async function run() {
  if (process.env.IDEALOOM_GROK_AUXILIARY === '1') return;
  const state = JSON.parse(read(stateFile));
  if (!state || activation !== state.activation || !active(state)) return;
  const id = connection.id;
  const core = await desktopCore(privateDir, 'grok-build', root);
  if (action === 'worker') {
    await runCaptureWorker({ database, id, openStore: core?.openCaptureStore, active: () => active(state),
      plan: (graph, readTopic, job, onUsage) => (core?.planRetention ?? planRetention)((schema, instructions, input) => {
        if (!active(state)) throw new Error('采集已停用。');
        return extract(state.grok, schema, instructions, input, onUsage);
      }, graph, readTopic, job) });
    return;
  }
  const event = await readEvent();
  if (!active(state) || (typeof event?.cwd === 'string' && /\/idealoom-grok-[a-zA-Z0-9]{6}\/?$/.test(event.cwd))) return;
  const store = (core?.openCaptureStore ?? openCaptureStore)(database);
  try {
    if (!captureEvent(store, id, state.surface, event)) return;
    const child = spawn(process.execPath, [script, 'worker', privateDir, activation], {
      detached: true, stdio: 'ignore', cwd: root,
    });
    child.on('error', () => {});
    child.unref();
  } finally { store.close(); }
}

if (background) {
  try { await run(); } catch { /* Do not echo private data or block agent turns. */ }
  if (action === 'hook') console.log('{"continue":true}');
} else {
  try { console.log(JSON.stringify(await configure())); }
  catch (error) {
    console.error(error instanceof SyntaxError ? '请核对 Grok Build 与 IdeaLoom 的 JSON 配置。' : error.message);
    process.exitCode = 1;
  }
}
