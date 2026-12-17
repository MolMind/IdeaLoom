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
import { installHooks, installed, removeHooks } from './plugin.js';
import { captureEvent, claudePath, extract } from './runtime.js';

const script = fileURLToPath(import.meta.url);
const root = resolve(dirname(script), '../..');
const connection = loomConnection('claude-code');
const [action, arg, activation] = process.argv.slice(2);
const background = action === 'hook' || action === 'worker';
const privateDir = resolve((background ? arg : process.env.IDEALOOM_PRIVATE_DIR) ?? join(homedir(), '.idealoom'));
const database = join(privateDir, 'capture.sqlite');
const stateFile = join(privateDir, 'claude-code.json');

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

function command(state) {
  return [state.node, state.script, 'hook', privateDir, state.activation].map(shellWord).join(' ');
}

function active(state) {
  try {
    const latest = JSON.parse(read(stateFile));
    return state.enabled && state.script === script && state.activation === latest.activation && latest.enabled
      && installed(command(state));
  } catch { return false; }
}

async function configure() {
  if (!['darwin', 'linux'].includes(process.platform) || Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error('Claude Code 接入需要 macOS / Linux 和 Node.js 24+。');
  }
  const original = read(stateFile);
  const previous = original === undefined ? null : JSON.parse(original);
  const directory = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
  const nested = relative(directory, privateDir);
  if (!(nested === '..' || nested.startsWith('..' + sep) || isAbsolute(nested))) {
    throw new Error('图谱目录不能包含私有队列。');
  }
  const receipt = join(directory, 'loom-' + connection.id + '.json');
  const existing = read(receipt);
  const snapshot = existing && JSON.parse(existing);
  const enabled = previous?.enabled && active(previous) && previous.directory === directory
    && snapshot?.id === connection.id && !snapshot.removed && snapshot.saveMode === 'automatic'
    && ['configured', 'capturing', 'captured', 'connected', 'organize_failed', 'error'].includes(snapshot.status);
  if (action === 'inspect') {
    return { enabled: Boolean(enabled), status: enabled ? snapshot.status : 'disconnected' };
  }
  if (action === 'disable') {
    if (!previous) return { status: 'disconnected' };
    write(stateFile, { ...previous, enabled: false }, original);
    const store = openCaptureStore(database);
    try { store.detach(connection.id); store.flush(); } finally { store.close(); }
    removeHooks(command(previous));
    return { status: 'disconnected' };
  }
  if (action !== 'enable' || (arg && arg !== '--migrate') || (activation && activation !== '--migrate')) {
    throw new Error('用法：node integrations/claude-code/capture.js inspect | enable [--migrate] | disable');
  }
  if (previous?.enabled && previous.directory !== directory) {
    throw new Error('请先停用原 Claude Code 接入，再切换安装位置。');
  }
  if (previous?.enabled && previous.script !== script && arg !== '--migrate') {
    throw new Error('请核对原接入来源，获准后使用 --migrate 迁移。');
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
  const reuse = enabled && previous.script === script;
  if (!reuse) {
    const claude = claudePath();
    const state = {
      enabled: true, delivery: 'settings-hooks', script, node: process.execPath,
      claude, directory, activation: randomUUID(),
    };
    viewerUrl = await prepareViewer();
    const store = openCaptureStore(database);
    try {
      if (previous?.enabled && previous.script !== script) removeHooks(command(previous));
      const undo = installHooks(command(state));
      try {
        store.attach(connection, directory, true);
        store.flush();
        write(stateFile, state, original);
      } catch (error) {
        undo();
        throw error;
      }
    } finally { store.close(); }
  } else viewerUrl = await prepareViewer();
  if (viewerUrl && process.env.IDEALOOM_NO_OPEN !== '1') openViewer(viewerUrl);
  return {
    status: reuse ? snapshot.status : 'configured',
    delivery: 'settings-hooks',
    reused: Boolean(reuse),
    viewerUrl,
    message: '请在新 Claude Code 对话中验证 IdeaLoom Hook。',
  };
}

async function run() {
  if (process.env.IDEALOOM_CLAUDE_AUXILIARY === '1') return;
  const state = JSON.parse(read(stateFile));
  if (!state || activation !== state.activation || !active(state)) return;
  const id = connection.id;
  const core = await desktopCore(privateDir, 'claude-code', root);
  if (action === 'worker') {
    await runCaptureWorker({
      database, id, openStore: core?.openCaptureStore, active: () => active(state),
      plan: (graph, readTopic, job, onUsage) => (core?.planRetention ?? planRetention)((schema, instructions, input) => {
        if (!active(state)) throw new Error('采集已停用。');
        return extract(state.claude, schema, instructions, input, onUsage);
      }, graph, readTopic, job),
    });
    return;
  }
  const event = await readEvent();
  if (!active(state) || (typeof event?.cwd === 'string' && /\/idealoom-claude-[a-zA-Z0-9]{6}\/?$/.test(event.cwd))) return;
  const store = (core?.openCaptureStore ?? openCaptureStore)(database);
  try {
    if (!captureEvent(store, id, event)) return;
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
    console.error(error instanceof SyntaxError ? '请核对 Claude Code 与 IdeaLoom 的 JSON 配置。' : error.message);
    process.exitCode = 1;
  }
}
