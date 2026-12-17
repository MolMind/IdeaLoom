import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { codexPath } from './codex-runtime.js';
import { hasCodexPluginCapture, pluginArgsHash, pluginStatePath, validatePluginRoot } from './codex-plugin-state.js';
import { openCaptureStore } from './viewer-capture-store.js';
import { loomConnection } from './viewer-device.js';
import { ensureViewer, openViewer } from './loom-viewer-launch.js';

function writeState(filename, state) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = filename + '-' + randomUUID();
  try {
    writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, filename);
  } finally { rmSync(temporary, { force: true }); }
}

export async function runCodexPlugin(root, argv) {
  const [action, ...rest] = argv;
  const isHook = action === 'hook';
  try {
    if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('IdeaLoom 需要 Node.js 24+。');
    if (process.platform === 'win32') throw new Error('IdeaLoom Codex 插件采集目前仅支持 macOS / Linux。');
    if (!['enable', 'disable', 'read', 'hook'].includes(action) || rest.length) {
      throw new Error('用法：node <插件目录>/scripts/capture.mjs enable|disable|read');
    }
    root = validatePluginRoot(root);
    const privateDirectory = resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom'));
    const directory = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
    const database = join(privateDirectory, 'capture.sqlite');
    const filename = pluginStatePath(database);
    if (isHook) {
      let state;
      try { state = JSON.parse(readFileSync(filename, 'utf8')); } catch { console.log('{}'); return; }
      const args = state.args;
      if (!Array.isArray(args) || args[5] !== root || !hasCodexPluginCapture(args)) { console.log('{}'); return; }
      const child = spawnSync(process.execPath, [join(root, 'runtime/src/viewer-capture.js'), 'viewer-hook', ...args], { stdio: 'inherit' });
      if (child.error || child.status !== 0) throw new Error('IdeaLoom Hook 子进程失败。');
      return;
    }
    if (action === 'read') {
      const child = spawnSync(process.execPath, [join(root, 'runtime/src/harness-connect.js'), 'read', 'codex'], { stdio: 'inherit' });
      if (child.error || child.status !== 0) throw new Error('IdeaLoom 读取失败。');
      return;
    }
    if (action === 'disable') {
      // Revoke first: queued workers re-check this before every claim and publish.
      writeState(filename, { version: 1, enabled: false, root });
      const store = openCaptureStore(database);
      try { store.detach(loomConnection('codex').id); store.flush(); } finally { store.close(); }
      console.log('IdeaLoom 插件采集已断开；已有图谱保留。请按需在 Codex 中停用或卸载插件。');
      return;
    }
    const nested = relative(directory, privateDirectory);
    if (!nested || !(nested === '..' || nested.startsWith('..' + sep) || isAbsolute(nested))) {
      throw new Error('请选择独立的展示目录，不能包含 IdeaLoom 的私有队列目录。');
    }
    const args = ['@global', database, codexPath({ includeDesktop: true }), process.env.IDEALOOM_CODEX_MODEL ?? '', '@plugin', root, randomUUID()];
    // Never silently combine legacy user hooks with the plugin route.
    const userHooks = join(resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex')), 'hooks.json');
    if (existsSync(userHooks) && /viewer-capture\.js|codex-capture\.js/.test(readFileSync(userHooks, 'utf8'))) {
      throw new Error('检测到 legacy IdeaLoom 用户 Hook；请先按旧指南 disable，原生审查插件后再启用，避免重复采集。');
    }
    writeState(filename, { version: 1, enabled: false, root });
    const store = openCaptureStore(database);
    try {
      // A new activation must not inherit an old pending/in-flight turn.
      store.detach(loomConnection('codex').id);
      store.attach({ ...loomConnection('codex'), saveMode: 'automatic' }, directory, true);
      store.flush();
    } finally { store.close(); }
    const web = join(privateDirectory, 'viewer-web');
    mkdirSync(web, { recursive: true, mode: 0o700 });
    if (existsSync(join(root, 'runtime/web'))) cpSync(join(root, 'runtime/web'), web, { recursive: true });
    cpSync(join(root, 'harness-connect.mjs'), join(web, 'harness-connect.mjs'));
    writeState(filename, { version: 1, enabled: true, root, args, argsHash: pluginArgsHash(args), configuredAt: new Date().toISOString() });
    const viewer = await ensureViewer(directory, web);
    if (viewer && process.env.IDEALOOM_NO_OPEN !== '1') openViewer(viewer);
    console.log(JSON.stringify({ status: 'configured', saveMode: 'automatic', viewerUrl: viewer ?? null,
      nativeHookTrust: 'not-verified', message: '仅登记待验证；在 Codex 原生界面分别审查 UserPromptSubmit 与 Stop，再以新会话真实普通对话验证。' }));
  } catch (error) {
    if (isHook) {
      // Hook failures must not interrupt a normal conversation or emit its text.
      console.error('IdeaLoom 插件采集未运行：' + error.message);
      console.log('{}');
    } else {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
