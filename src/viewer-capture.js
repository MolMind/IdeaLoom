import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { snapshotFormat } from '../public/snapshot.js';
import { codexHookEvents as events, codexHookPath, hasCodexCapture, readCodexHookConfig, shellWord } from './codex-hooks.js';
import { bounded, codexPath, readEvent, validId, withinProject } from './codex-runtime.js';
import { hasCodexPluginCapture } from './codex-plugin-state.js';
import { openCaptureStore } from './viewer-capture-store.js';
import { localDevice, loomConnection } from './viewer-device.js';
import { desktopCore } from '../integrations/dsh-native/desktop-core.js';
import { planCanvas, planGraph } from './viewer-plan.js';
import { ensureViewer, openViewer } from './loom-viewer-launch.js';

const script = fileURLToPath(import.meta.url);
const globalScope = '@global';
const userHooks = () => join(resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex')), 'hooks.json');
const projectId = project => createHash('sha256').update(project).digest('hex').slice(0, 24);
const hookCommand = args => [process.execPath, script, 'viewer-hook', ...args].map(shellWord).join(' ');
const ownsHandler = ({ command } = {}) => typeof command === 'string'
  && (command.includes("/viewer-capture.js' 'viewer-hook' ") || command.includes("/codex-capture.js' hook "));
const enabled = (project, args) => args[4] === '@plugin'
  ? hasCodexPluginCapture(args)
  : hasCodexCapture(project, value => value === hookCommand(args), args[4]);
const captureId = project => project === globalScope ? loomConnection('codex').id : projectId(project);

async function configure(action, path) {
  if (process.platform === 'win32') throw new Error('首版自动接入支持 macOS 和 Linux 上的本机 Codex。');
  const project = path ? realpathSync(path) : globalScope;
  const global = project === globalScope;
  const filename = global ? userHooks() : codexHookPath(project);
  const privateDirectory = resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom'));
  const directory = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
  const relativePrivate = relative(directory, privateDirectory);
  if (!relativePrivate || !(relativePrivate === '..' || relativePrivate.startsWith('..' + sep) || isAbsolute(relativePrivate))) {
    throw new Error('请选择独立的展示目录，不能包含 IdeaLoom 的私有队列目录。');
  }
  const database = join(privateDirectory, 'capture.sqlite');
  const enable = action === 'enable';
  const config = readCodexHookConfig(project, filename);
  config.hooks ??= {};
  if (typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw new Error('hooks.json 的 hooks 应为对象。');
  const before = JSON.stringify(config);
  const args = enable ? [project, database, codexPath({ includeDesktop: true }), process.env.IDEALOOM_CODEX_MODEL ?? ''] : [];
  if (enable && global) args.push(filename);
  const command = enable ? hookCommand(args) : '';
  for (const event of events) {
    const groups = (config.hooks[event] ?? []).flatMap(group => {
      const hooks = group.hooks.filter(handler => !ownsHandler(handler));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (enable) groups.push({ hooks: [{ type: 'command', command, timeout: 10 }] });
    if (groups.length) config.hooks[event] = groups;
    else delete config.hooks[event];
  }
  const changed = JSON.stringify(config) !== before;
  const initial = global ? loomConnection('codex') : {
    format: snapshotFormat, version: 1, id: projectId(project), project: basename(project).slice(0, 140),
    harness: 'codex', device: localDevice(), revision: 0, canvas: null,
  };
  const store = openCaptureStore(database);
  try {
    if (global && enable) store.attach({ ...initial, saveMode: 'automatic' }, directory, true);
    if (changed) {
      mkdirSync(dirname(filename), { recursive: true });
      const temporary = join(dirname(filename), `.hooks-${randomUUID()}.tmp`);
      try {
        writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        renameSync(temporary, filename);
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    if (global) {
      if (!enable) store.detach(initial.id);
      store.flush();
    } else {
      store.configure(directory, initial, enable);
      store.publish(initial.id);
    }
  } finally {
    store.close();
  }
  const scope = global ? 'Codex 全局归档' : `项目 ${project}`;
  const viewer = enable && global ? await ensureViewer(directory, join(privateDirectory, 'viewer-web')) : undefined;
  if (viewer && process.env.IDEALOOM_NO_OPEN !== '1') openViewer(viewer);
  console.log(enable
    ? `已配置 ${scope}\n${viewer ? `本机图谱 ${viewer}\n` : ''}请在 Codex 的 /hooks 或桌面 Hooks 设置中信任两个 IdeaLoom Hook，然后用新会话验证。`
    : `已断开${scope}的自动记录。`);
}

async function hook(args) {
  const [project, database] = args;
  const event = await readEvent();
  if (!events.includes(event?.hook_event_name) || !validId(event.session_id) || !validId(event.turn_id)
    || (project !== globalScope && !withinProject(project, event.cwd)) || !enabled(project, args)) return;
  const id = captureId(project);
  const core = args[4] === '@plugin' && await desktopCore(dirname(database), 'codex', args[5]);
  const store = (core?.openCaptureStore ?? openCaptureStore)(database);
  try {
    const { session_id: session, turn_id: turn } = event;
    if (event.hook_event_name === 'UserPromptSubmit') {
      const prompt = bounded(event.prompt);
      if (prompt) store.remember(id, session, turn, prompt);
    } else {
      store.ready(id, session, turn, bounded(event.last_assistant_message), typeof event.model === 'string' ? event.model : '');
      const child = spawn(process.execPath, [script, 'viewer-worker', ...args], {
        detached: true, stdio: 'ignore', cwd: dirname(script),
      });
      child.on('error', () => log(database, 'worker-start'));
      child.unref();
    }
  } finally { store.close(); }
}

async function worker(args) {
  const [project, database, codex, model] = args;
  const global = project === globalScope;
  const id = captureId(project);
  const core = args[4] === '@plugin' && await desktopCore(dirname(database), 'codex', args[5]);
  return runCaptureWorker({ database, id, global, openStore: core?.openCaptureStore, active: () => enabled(project, args),
    plan: (graph, readTopic, job, onUsage) => planGraph(codex, model, graph, readTopic, job, onUsage, core?.planRetention),
    projectPlan: (canvas, job, onUsage) => planCanvas(codex, model, canvas, job, onUsage) });
}

export async function runCaptureWorker({ database, id, global = true, active, plan, projectPlan, openStore = openCaptureStore }) {
  if (!active()) return;
  const store = openStore(database);
  try {
    if (global) {
      store.flush();
      const { directory } = store.graph(id);
      void ensureViewer(directory, join(dirname(database), 'viewer-web')).catch(() => log(database, 'viewer-start'));
    }
    else store.publish(id);
    while (active()) {
      const claim = randomUUID();
      const task = store.claim(id, claim);
      if (!task) break;
      let stage = 'context';
      const report = (outcome, error) => {
        const turn = createHash('sha256').update(JSON.stringify([task.job.session, task.job.turn])).digest('hex').slice(0, 12);
        const code = error.code ?? error.name;
        const reason = /^(?:(?:CODEX|GROK)_[A-Z_]+|RETENTION_CONFLICT|INVALID_PLAN|OVERVIEW_CONFLICT|ERR_SQLITE_ERROR|SyntaxError|EACCES|ENOSPC|ENOENT)$/.test(code)
          ? code : 'Error';
        log(database, `${outcome} ${stage} ${reason} turn=${turn}`);
      };
      try {
        const onUsage = event => {
          try { store.recordUsage(id, event); store.flush(); }
          catch { log(database, 'usage-record-failed'); }
        };
        const processTurn = async () => {
          if (!active()) return;
          if (global) {
            stage = 'context';
            const graph = store.graph(id, undefined, task.job.session);
            stage = 'plan';
            const batch = await plan(graph, topic => store.graph(id, topic).snapshot, task.job, onUsage);
            stage = 'publish';
            if (active()) store.publishGraph(id, batch.topics, claim, batch);
          } else if (task.current.archived) {
            stage = 'publish';
            store.finish(id, claim, null);
          } else {
            stage = 'plan';
            const canvas = await projectPlan(task.current.canvas, task.job, onUsage);
            stage = 'publish';
            if (active()) store.finish(id, claim, canvas);
          }
        };
        try {
          await processTurn();
        } catch (error) {
          const transient = ['CODEX_TRANSIENT', 'CODEX_TIMEOUT'].includes(error.code);
          if (!transient && error.code !== 'RETENTION_CONFLICT' && (global || error.message !== 'codex-exec')) throw error;
          report('retry', error);
          if (transient) await delay(1000);
          await processTurn();
        }
      } catch (error) {
        report('failed', error);
        store.fail(id, claim);
      }
      if (global) store.flush();
      else store.publish(id);
    }
  } finally { store.close(); }
}

function log(database, stage) {
  try {
    appendFileSync(database + '.log', `${new Date().toISOString()} ${stage}\n`, { mode: 0o600 });
  } catch { /* Failure reporting must not interrupt normal Codex conversations. */ }
}

if (process.argv[1] && realpathSync(process.argv[1]) === script) {
  const [action, ...args] = process.argv.slice(2);
  try {
    if (action === 'viewer-hook') await hook(args);
    else if (action === 'viewer-worker') await worker(args);
    else if (['enable', 'disable'].includes(action) && args.length <= 1) await configure(action, args[0]);
    else throw new Error('用法：node harness-connect.mjs enable|disable');
  } catch (error) {
    if (action === 'viewer-hook' || action === 'viewer-worker') log(args[1], action + ' ' + (error.code ?? error.name));
    else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
  if (action === 'viewer-hook') console.log('{}');
}
