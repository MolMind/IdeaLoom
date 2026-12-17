import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { readdir, readFile, open, writeFile, rename, rm, mkdir, mkdtemp } from 'node:fs/promises';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { enableHistory, openCaptureStore, suggestionSettings } from './viewer-capture-store.js';
import { loomConnection } from './viewer-device.js';
import { pathToFileURL } from 'node:url';
import { snapshotFile, snapshotLimit, validateSnapshot } from '../public/snapshot.js';

const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', txt: 'text/plain', json: 'application/json' };
const releaseDownloads = new Set(['IdeaLoom-macOS-preview.dmg', 'idealoom-connect-mac.zip', 'idealoom-deepseek-plugin.tgz', 'idealoom-codex-plugin.tar.gz', 'idealoom-claude-code.tgz', 'idealoom-grok-build.tgz']);
const setupHosts = new Set(['codex', 'claude-code', 'deepseek-harness', 'grok-build']);
const execFileAsync = promisify(execFile);
export const viewerProtocol = 10;
export const viewerInstance = directory => createHash('sha256').update(resolve(directory)).digest('hex');
const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const retireWorker = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil((async () => {
  const keys = await caches.keys();
  await Promise.all(keys.filter(key => key.startsWith('idealoom-shell:' + self.registration.scope + ':'))
    .map(key => caches.delete(key)));
  await self.registration.unregister();
  const pages = await self.clients.matchAll({ type: 'window' });
  await Promise.allSettled(pages.map(page => page.navigate(page.url)));
})()));
`;

function viewOf(snapshot) {
  const value = pick(snapshot, ['id', 'project', 'harness', 'scope', 'connection', 'saveMode', 'removed', 'topicRemoved', 'archived', 'pinned', 'status', 'revision', 'updatedAt', 'canvasUpdatedAt']);
  if (snapshot.device) value.device = pick(snapshot.device, ['id', 'name']);
  if (snapshot.tokenUsage) value.tokenUsage = pick(snapshot.tokenUsage, ['scope', 'inputTokens', 'outputTokens',
    'totalTokens', 'cachedInputTokens', 'requests', 'unknownRequests', 'since', 'updatedAt']);
  if (snapshot.links) value.links = snapshot.links.map(link => pick(link, ['to', 'kind']));
  if (snapshot.suggestions) value.suggestions = snapshot.suggestions.map(s => ({
    ...pick(s,['id','harness','anchor','level','title','reason','trial','createdAt','updatedAt','status']),
    trigger:pick(s.trigger,['session','turn','from','quote']),
    ...(s.response && {response:pick(s.response,['session','turn','from','quote'])}),
    basis:s.basis.map(r => pick(r,['topic','node','revision'])),
  }));
  // A legacy workspace is also its collector's only connection receipt. Hide
  // the removed canvas, not that live connection, without changing stored state.
  if (snapshot.topicRemoved && snapshot.scope !== 'topic') {
    return { ...value, revision: 0, canvas: null };
  }
  value.canvas = snapshot.canvas && {
    title: snapshot.canvas.title, summary: snapshot.canvas.summary,
    nodes: snapshot.canvas.nodes.map(node => ({
      ...pick(node, ['id', 'type', 'title', 'detail', 'confirmation']),
      position: pick(node.position, ['x', 'y']), source: pick(node.source, ['session', 'turn', 'from', 'quote']),
      ...(node.evidence && { evidence: node.evidence.map(source => pick(source, ['session', 'turn', 'from', 'quote'])) }),
    })),
    relations: snapshot.canvas.relations.map(link => pick(link, ['id', 'kind', 'from', 'to'])),
  };
  return value;
}

// Read only the native tables emitted by Codex for this installed plugin.
// A recorded trust hash is not proof of delivery. Never promote a receipt.
// trusted_content_hash must match the current hooks.json; a stale hash means
// Codex still shows “needs review” and hooks will not run.
function hookReviewed(section, contentHash) {
  if (!section) return false;
  if (section.contentHash) return section.contentHash === contentHash;
  return Boolean(section.trustedHash);
}

async function codexAvailability(database) {
  let state;
  try {
    state = JSON.parse(await readFile(join(dirname(database), 'codex-plugin.json'), 'utf8'));
  } catch (error) {
    return error.code === 'ENOENT' ? null : 'configured'; // legacy capture has no plugin
  }
  if (!state?.enabled) return 'disconnected';
  const match = /^(.*)\/plugins\/cache\/([\w.-]+)\/idealoom\/[^/]+$/.exec(state.root);
  if (!match) return 'configured';
  const [, home, source] = match;
  const hooksPath = join(state.root, 'hooks/hooks.json');
  if (!existsSync(hooksPath)) return 'disconnected';
  let contentHash;
  try { contentHash = createHash('sha256').update(await readFile(hooksPath)).digest('hex'); }
  catch { return 'configured'; }
  let config;
  try { config = await readFile(join(home, 'config.toml'), 'utf8'); }
  catch { return 'configured'; }
  const plugin = 'idealoom@' + source;
  const sections = new Map();
  let section;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      section = {};
      const key = /^\[(.+)\]\s*(?:#.*)?$/.exec(line)?.[1];
      if (key) sections.set(key.replaceAll("'", '"'), section);
    } else if (section) {
      const enabled = /^enabled\s*=\s*(true|false)\s*(?:#.*)?$/.exec(line);
      if (enabled) section.enabled = enabled[1] === 'true';
      const content = /^trusted_content_hash\s*=\s*["']sha256:([a-f0-9]{64})["']\s*(?:#.*)?$/.exec(line);
      if (content) section.contentHash = content[1];
      const trusted = /^trusted_hash\s*=\s*["']sha256:([a-f0-9]{64})["']\s*(?:#.*)?$/.exec(line);
      if (trusted) section.trustedHash = trusted[1];
    }
  }
  const installed = sections.get('plugins."' + plugin + '"');
  const hooks = ['user_prompt_submit','stop'].map(event =>
    sections.get('hooks.state."' + plugin + ':hooks/hooks.json:' + event + ':0:0"'));
  const reviewed = hooks.every(hook => hookReviewed(hook, contentHash));
  if (source === 'idealoom-local' && installed?.enabled && reviewed
      && hooks.some(h=>h.enabled === false)) return 'restorable';
  if (installed?.enabled === false || hooks.some(hook => hook?.enabled === false)) return 'disconnected';
  return installed?.enabled && reviewed ? null : 'configured';
}

export function startViewer({ port, directory, web, host = '127.0.0.1', publicOrigin, basePath = '',
  database = join(resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom')), 'capture.sqlite') }) {
  // Compare canonical origins verbatim: accepting URL normalization here could
  // accidentally admit credentials, paths, or a different browser origin.
  if (publicOrigin !== undefined) {
    let parsed;
    try { parsed = new URL(publicOrigin); } catch { /* Report a configuration error below. */ }
    if (typeof publicOrigin !== 'string' || !parsed || !['http:', 'https:'].includes(parsed.protocol)
      || parsed.origin !== publicOrigin) throw new TypeError('publicOrigin must be an exact http(s) origin without a path or credentials');
  }
  if (typeof basePath !== 'string' || (basePath !== '' && (basePath.trim() !== basePath
    || !/^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(basePath)
    || basePath.split('/').some(part => part === '.' || part === '..')))) {
    throw new TypeError('basePath must be empty or an absolute path without a trailing slash or dot segments');
  }
  const instance = viewerInstance(directory);
  const cache = new Map();
  let loading;
  // Public site may call the local viewer to finish Connect without a protocol prompt.
  const trustedConnectOrigins = new Set(String(process.env.IDEALOOM_TRUSTED_CONNECT_ORIGINS
    ?? 'https://molmind.cn,https://www.molmind.cn')
    .split(',').map(value => value.trim()).filter(Boolean));
  const brewPaths = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew', '/home/linuxbrew/.linuxbrew/bin/brew'];
  const nodePaths = [
    process.execPath,
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/opt/homebrew/opt/node@24/bin/node',
    '/usr/local/opt/node@24/bin/node',
    '/home/linuxbrew/.linuxbrew/bin/node',
    '/home/linuxbrew/.linuxbrew/opt/node@24/bin/node',
  ];
  let nodeProbe;
  let setupInstall = null;

  function findBrew() {
    return brewPaths.find(path => existsSync(path)) ?? null;
  }

  function cleanOutputLine(value) {
    return String(value).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);
  }

  function setJobProgress(job, value, message) {
    if (setupInstall !== job || job.state !== 'running') return;
    job.progress = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    if (message !== undefined) job.message = message;
  }

  function finishJob(job, error) {
    if (setupInstall !== job) return;
    if (error) {
      job.state = 'error';
      job.error = error instanceof Error ? error.message : String(error);
      job.message = job.error;
      job.progress = Math.min(job.progress ?? 0, 99);
    } else {
      job.state = 'done';
      job.error = null;
      job.progress = 100;
    }
    job.finishedAt = new Date().toISOString();
  }

  async function probeNode(path) {
    try {
      const { stdout } = await execFileAsync(path, ['--version'], { timeout: 1500, maxBuffer: 1024 * 1024 });
      const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(stdout).trim());
      if (!match) return null;
      return { path, version: match[0].replace(/^v/, ''), major: Number(match[1]) };
    } catch {
      return null;
    }
  }

  async function detectNode(force = false) {
    const now = Date.now();
    if (!force && nodeProbe && (now - nodeProbe.at < 1000 || setupInstall?.state === 'running')) {
      return nodeProbe.value;
    }
    const required = 24;
    const brew = findBrew();
    const currentMajor = Number(process.versions.node.split('.')[0]);
    if (Number.isInteger(currentMajor) && currentMajor >= required) {
      const value = {
        required,
        current: process.versions.node,
        ok: true,
        version: process.versions.node,
        path: process.execPath,
        installable: Boolean(brew),
        manager: brew ? 'homebrew' : null,
      };
      nodeProbe = { at: now, value };
      return value;
    }
    const seen = new Set();
    let best = null;
    for (const path of nodePaths) {
      if (!path || seen.has(path)) continue;
      seen.add(path);
      if (!existsSync(path)) continue;
      const result = await probeNode(path);
      if (!result) continue;
      if (!best || result.major > best.major) best = result;
    }
    const value = {
      required,
      current: process.versions.node,
      ok: Boolean(best && best.major >= required),
      version: best?.version ?? null,
      path: best?.path ?? null,
      installable: Boolean(brew),
      manager: brew ? 'homebrew' : null,
    };
    nodeProbe = { at: now, value };
    return value;
  }

  function connectPlistMeta(plist) {
    if (typeof plist !== 'string') return { version: null, build: null };
    return {
      version: /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null,
      build: /<key>CFBundleVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null,
    };
  }

  let connectPackageCache = { mtimeMs: -1, meta: null };
  function bundledConnectMeta(archive) {
    if (!existsSync(archive)) return null;
    let mtimeMs = 0;
    try { mtimeMs = statSync(archive).mtimeMs; } catch { return null; }
    if (connectPackageCache.mtimeMs === mtimeMs) return connectPackageCache.meta;
    let meta = null;
    try {
      const plist = execFileSync('/usr/bin/unzip', ['-p', archive, 'IdeaLoom Connect.app/Contents/Info.plist'], {
        encoding: 'utf8', maxBuffer: 64 * 1024, timeout: 5000,
      });
      meta = connectPlistMeta(plist);
    } catch { meta = null; }
    connectPackageCache = { mtimeMs, meta };
    return meta;
  }

  function detectConnect() {
    const supported = process.platform === 'darwin';
    const appPaths = [join(homedir(), 'Applications', 'IdeaLoom Connect.app'), '/Applications/IdeaLoom Connect.app'];
    const appPath = appPaths.find(path => existsSync(path)) ?? null;
    const archive = join(web, 'idealoom-connect-mac.zip');
    const installable = supported && existsSync(archive);
    let version = null, build = null;
    if (appPath) {
      try {
        const meta = connectPlistMeta(readFileSync(join(appPath, 'Contents/Info.plist'), 'utf8'));
        version = meta.version;
        build = meta.build;
      } catch { /* Treat as installed but unknown revision. */ }
    }
    const expected = installable ? bundledConnectMeta(archive) : null;
    const outdated = Boolean(appPath && expected?.build && build && build !== expected.build);
    return {
      platform: process.platform,
      supported,
      installed: Boolean(appPath),
      path: appPath,
      installable,
      version,
      build,
      expectedVersion: expected?.version ?? null,
      expectedBuild: expected?.build ?? null,
      outdated,
    };
  }

  const activeConnect = new Set();
  async function openExternalUrl(url) {
    const program = process.platform === 'darwin' ? '/usr/bin/open'
      : process.platform === 'linux' ? 'xdg-open' : null;
    if (!program) throw new Error('当前系统不支持自动打开客户端。');
    await execFileAsync(program, [url], { timeout: 8000, maxBuffer: 1024 * 1024 });
  }

  function runCommand(file, args, { env, onLine } = {}) {
    return new Promise((resolveCommand, rejectCommand) => {
      let child;
      try {
        child = spawn(file, args, {
          env: { ...process.env, ...env },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        rejectCommand(error);
        return;
      }
      let stderr = '';
      let buffer = '';
      const read = chunk => {
        buffer += chunk.toString('utf8');
        const pieces = buffer.split(/\r?\n|\r/);
        buffer = pieces.pop() ?? '';
        for (const piece of pieces) if (piece.trim()) onLine?.(piece);
      };
      child.stdout?.on('data', read);
      child.stderr?.on('data', chunk => {
        read(chunk);
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.once('error', rejectCommand);
      child.once('close', code => {
        if (buffer.trim()) onLine?.(buffer);
        if (code === 0) {
          resolveCommand();
          return;
        }
        rejectCommand(new Error(cleanOutputLine(stderr) || `命令退出码 ${code}`));
      });
    });
  }

  async function installNode(job) {
    const brew = findBrew();
    if (!brew) throw new Error('未找到 Homebrew，无法自动安装 Node.js 24+。');
    setJobProgress(job, 8, '正在通过 Homebrew 安装 Node.js 24…');
    let lines = 0;
    await runCommand(brew, ['install', 'node@24'], {
      env: {
        HOMEBREW_NO_AUTO_UPDATE: '1',
        HOMEBREW_NO_ANALYTICS: '1',
        HOMEBREW_NO_INSTALL_CLEANUP: '1',
        HOMEBREW_NO_ENV_HINTS: '1',
      },
      onLine: line => {
        const message = cleanOutputLine(line);
        if (!message) return;
        lines += 1;
        setJobProgress(job, Math.min(88, 12 + lines * 2), message);
      },
    });
    setJobProgress(job, 92, '正在校验 Node.js 24+…');
    const node = await detectNode(true);
    if (!node.ok) throw new Error('安装后仍未检测到 Node.js 24+。');
    setJobProgress(job, 100, `Node.js ${node.version} 已准备就绪。`);
  }

  async function installConnect(job) {
    if (process.platform !== 'darwin') throw new Error('仅支持在 macOS 自动安装 IdeaLoom Connect。');
    const archive = join(web, 'idealoom-connect-mac.zip');
    if (!existsSync(archive)) throw new Error('当前页面未随附 IdeaLoom Connect 安装包。');
    const applications = join(homedir(), 'Applications');
    const target = join(applications, 'IdeaLoom Connect.app');
    const systemTarget = '/Applications/IdeaLoom Connect.app';
    const staging = await mkdtemp(join(tmpdir(), 'idealoom-connect-install-'));
    try {
      setJobProgress(job, 10, detectConnect().outdated ? '正在解压新版 IdeaLoom Connect…' : '正在解压 IdeaLoom Connect…');
      await runCommand('/usr/bin/ditto', ['-x', '-k', archive, staging]);
      const source = join(staging, 'IdeaLoom Connect.app');
      if (!existsSync(source)) throw new Error('安装包中未找到 IdeaLoom Connect.app。');
      setJobProgress(job, 45, detectConnect().outdated ? '正在更新 IdeaLoom Connect…' : '正在安装 IdeaLoom Connect…');
      await mkdir(applications, { recursive: true });
      await rm(target, { recursive: true, force: true });
      await runCommand('/usr/bin/ditto', [source, target]);
      // Prefer ~/Applications, but keep /Applications in sync when a copy already exists.
      if (existsSync(systemTarget)) {
        try {
          await rm(systemTarget, { recursive: true, force: true });
          await runCommand('/usr/bin/ditto', [source, systemTarget]);
        } catch { /* User Applications is enough for detectConnect and URL handoff. */ }
      }
      setJobProgress(job, 78, '正在注册 IdeaLoom Connect…');
      const register = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
      if (existsSync(register)) {
        for (const app of [target, systemTarget].filter(existsSync)) {
          try { await runCommand(register, ['-f', app]); }
          catch { /* LaunchServices may index the Applications folder on its own. */ }
        }
      }
      setJobProgress(job, 94, '正在校验 IdeaLoom Connect…');
      const status = detectConnect();
      if (!status.installed) throw new Error('安装后仍未检测到 IdeaLoom Connect。');
      if (status.outdated) throw new Error('更新后仍不是页面附带的 Connect 版本，请重试。');
      setJobProgress(job, 100, status.version
        ? `IdeaLoom Connect ${status.version} 已准备就绪。`
        : 'IdeaLoom Connect 已准备就绪。');
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  function startSetupInstall(target) {
    if (setupInstall?.state === 'running') return setupInstall;
    const job = {
      target,
      state: 'running',
      progress: 0,
      message: target === 'node' ? '正在准备安装 Node.js 24…' : '正在准备安装 IdeaLoom Connect…',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
    };
    setupInstall = job;
    const runner = target === 'node' ? installNode : installConnect;
    runner(job).then(() => finishJob(job, null), error => finishJob(job, error));
    return job;
  }

  async function readGraph() {
    const entries = await readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const records = [];
    const usageRecords = [];
    let removedCodex, canRestore = false;
    function retain(snapshot) {
      if (snapshot.removed && snapshot.status === 'disconnected' && snapshot.harness === 'codex'
          && snapshot.scope === 'harness' && snapshot.saveMode === 'automatic') removedCodex = snapshot.id;
      if (snapshot.scope !== 'topic') usageRecords.push(pick(snapshot, ['id', 'harness', 'scope', 'device', 'removed', 'tokenUsage']));
      if ((!snapshot.topicRemoved || snapshot.scope !== 'topic') && (!snapshot.removed || snapshot.canvas)) records.push(snapshot);
    }
    const failedIds = [];
    const live = new Set();
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const [, id] = snapshotFile.exec(entry.name) ?? [];
      if (!id || !entry.isFile()) continue;
      live.add(entry.name);
      const prior = cache.get(entry.name);
      try {
        const file = await open(join(directory, entry.name), 'r');
        try {
          const { ino, mtimeMs, size } = await file.stat();
          if (size > snapshotLimit) throw new Error('snapshot size');
          if (prior?.key === `${ino}/${mtimeMs}/${size}`) {
            retain(prior.snapshot);
          }
          else {
            const snapshot = viewOf(validateSnapshot(JSON.parse(await file.readFile('utf8'))));
            if (snapshot.id !== id) throw new Error('snapshot id');
            retain(snapshot);
            cache.set(entry.name, { key: `${ino}/${mtimeMs}/${size}`, snapshot });
          }
        } finally {
          await file.close();
        }
      } catch {
        failedIds.push(id);
        if (prior) retain(prior.snapshot);
      }
    }
    for (const name of cache.keys()) if (!live.has(name)) cache.delete(name);
    if (!publicOrigin) {
      const localId = loomConnection('codex').id;
      const index = records.findIndex(r => r.id === localId && r.harness === 'codex' && r.scope === 'harness'
        && !r.removed && r.saveMode !== 'manual' && r.status !== 'disconnected');
      if (index !== -1 || removedCodex === localId) {
        let status = await codexAvailability(database);
        canRestore = !failedIds.includes(localId) && status === 'restorable';
        if (index !== -1) {
          if (status === 'restorable') status = 'disconnected';
          if (!status && ['connected','error'].includes(records[index].status)) {
            try {
              const marker = JSON.parse(await readFile(join(dirname(database),'codex-recheck.json'),'utf8'));
              if (marker.id === localId && marker.updatedAt === records[index].updatedAt) status = 'configured';
            } catch (error) { if (error.code !== 'ENOENT') status = 'configured'; }
          }
          // Overlay on a copy so toggling a Hook invalidates the ETag even if
          // the cached receipt and the graph on disk haven't changed.
          if (status) {
            records[index] = { ...records[index], status, hookDisabled: status === 'disconnected' };
          }
        }
      }
    }
    const body = JSON.stringify({ records, failedIds, usageRecords, ...(canRestore && {canRestore}) });
    const etag = '"' + createHash('sha256').update(body).digest('hex') + '"';
    return { body, etag, records, failedIds, canRestore };
  }

  const server = createServer(async (request, response) => {
    const address = server.address();
    const origin = publicOrigin ?? `http://127.0.0.1:${address.port}`;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const requestOrigin = request.headers.origin;
    const localBridge = !publicOrigin && host === '127.0.0.1'
      && typeof requestOrigin === 'string' && trustedConnectOrigins.has(requestOrigin);
    const allowBridgeCors = () => {
      if (!localBridge) return;
      response.setHeader('Access-Control-Allow-Origin', requestOrigin);
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
      response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      response.setHeader('Vary', 'Origin');
    };
    const reject = (status, error) => {
      allowBridgeCors();
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'private, no-store');
      return response.writeHead(status).end(request.method === 'HEAD' ? undefined : JSON.stringify({ error }));
    };
    // Deliberately ignore all forwarded headers. A proxy must preserve Host,
    // and only the explicitly configured public origin may access this server.
    // Trusted public Connect pages may call the local viewer setup bridge.
    if (request.headers.host !== new URL(origin).host
      || (requestOrigin !== undefined && requestOrigin !== origin && !localBridge)) {
      return reject(403, '请求来源不匹配，请从当前图谱的同源地址操作。');
    }
    let url;
    try { url = new URL(request.url, origin); }
    catch { return reject(403, '请求地址无效，请刷新图谱页面后重试。'); }
    if (url.origin !== origin) return reject(403, '请求来源不匹配，请从当前图谱的同源地址操作。');
    if (basePath && url.pathname === basePath) {
      if (!['GET', 'HEAD'].includes(request.method)) return reject(403, '请求路径不支持此操作，请刷新图谱页面后重试。');
      return response.writeHead(308, { Location: `${basePath}/${url.search}` }).end();
    }
    if (!url.pathname.startsWith(`${basePath}/`)) return reject(404, '接口不存在，请确认图谱页面地址及服务版本。');
    const pathname = url.pathname.slice(basePath.length);
    const bridgeSetupPath = localBridge && ['/api/setup', '/api/setup/install', '/api/setup/open',
      '/api/connections/codex/click', '/api/connections/codex/restore-click',
      '/api/connections/deepseek-harness/click', '/api/connection-status'].includes(pathname);
    if (request.method === 'OPTIONS' && bridgeSetupPath) {
      allowBridgeCors();
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      response.setHeader('Access-Control-Max-Age', '600');
      return response.writeHead(204).end();
    }
    const connectClick = !publicOrigin && host === '127.0.0.1' && request.method === 'POST'
      && ['/api/connections/codex/click','/api/connections/codex/restore-click','/api/connections/deepseek-harness/click'].includes(pathname);
    const setupInstallRequest = !publicOrigin && host === '127.0.0.1' && request.method === 'POST'
      && pathname === '/api/setup/install';
    const setupOpenRequest = !publicOrigin && host === '127.0.0.1' && request.method === 'POST'
      && pathname === '/api/setup/open';
    const setupHistory = !publicOrigin && pathname === '/api/history/enable' && request.method === 'POST';
    const settings = !publicOrigin && host === '127.0.0.1' && pathname === '/api/settings/suggestions';
    const removal = /^\/api\/connections\/([a-f0-9]{24})\/remove$/.exec(pathname);
    const topicAction = /^\/api\/topics\/([a-f0-9]{24})\/(rename|remove|archive|unarchive|pin|unpin)$/.exec(pathname);
    if (!['GET', 'HEAD'].includes(request.method) && !(request.method === 'POST'
      && (removal || topicAction || settings || setupHistory || connectClick || setupInstallRequest || setupOpenRequest))) {
      return reject(403, '接口不支持此操作，请确认地址，或更新并重启本机图谱服务。');
    }

    try {
      if (pathname.startsWith('/api/')) {
        const site = request.headers['sec-fetch-site'];
        const samePage = !requestOrigin || requestOrigin === origin;
        const bridgeOk = bridgeSetupPath && localBridge;
        if ((!samePage && !bridgeOk)
          || (site && site !== 'same-origin' && site !== 'none' && !(bridgeOk && site === 'cross-site'))) {
          return reject(403, '请求来源不匹配，请从当前图谱的同源页面操作。');
        }
        allowBridgeCors();
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'private, no-store');
        // A custom URL alone cannot demonstrate a user gesture on the local viewer.
        // No caller-supplied fields, no activation or command execution here.
        if (setupInstallRequest) {
          const allowedOrigin = request.headers.origin === origin
            || (localBridge && trustedConnectOrigins.has(request.headers.origin));
          const allowedSite = request.headers['sec-fetch-site'] === 'same-origin'
            || (localBridge && request.headers['sec-fetch-site'] === 'cross-site');
          if (!allowedOrigin || request.headers['content-type'] !== 'application/json' || !allowedSite) {
            return reject(403, '仅允许本机图谱页面自动安装运行环境。');
          }
          const limit = 1024;
          if (Number(request.headers['content-length']) > limit) {
            request.resume();
            return reject(413, '请求内容过大。');
          }
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += chunk.length;
            if (size <= limit) chunks.push(chunk);
          }
          if (size > limit) return reject(413, '请求内容过大。');
          let payload;
          try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return reject(400, '请求需为有效 JSON。'); }
          if (!payload || typeof payload !== 'object'
            || !['node', 'connect'].includes(payload.target)) {
            return reject(400, '安装目标无效。');
          }
          response.end(JSON.stringify(startSetupInstall(payload.target)));
          return;
        }
        if (setupOpenRequest) {
          const allowedOrigin = request.headers.origin === origin
            || (localBridge && trustedConnectOrigins.has(request.headers.origin));
          const allowedSite = request.headers['sec-fetch-site'] === 'same-origin'
            || (localBridge && request.headers['sec-fetch-site'] === 'cross-site');
          if (!allowedOrigin || request.headers['content-type'] !== 'application/json' || !allowedSite) {
            return reject(403, '仅允许本机图谱页面自动打开客户端。');
          }
          const limit = 8192;
          if (Number(request.headers['content-length']) > limit) {
            request.resume();
            return reject(413, '请求内容过大。');
          }
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += chunk.length;
            if (size <= limit) chunks.push(chunk);
          }
          if (size > limit) return reject(413, '请求内容过大。');
          let payload;
          try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return reject(400, '请求需为有效 JSON。'); }
          const target = payload?.target;
          if (!['deepseek', 'deepseek-connect', 'codex-connect', 'codex-restore', 'codex-new', 'claude-code-connect', 'grok-build-connect'].includes(target)) {
            return reject(400, '打开目标无效。');
          }
          if (target.endsWith('-connect') || target === 'codex-restore') {
            const client = target === 'codex-restore' ? 'codex' : target.slice(0, -8);
            const restore = target === 'codex-restore';
            if (activeConnect.has(client)) return reject(409, '正在连接，请稍后重试。');
            activeConnect.add(client);
            try {
              const status = client === 'codex' && await codexAvailability(database);
              if (restore !== (status === 'restorable')) return reject(409,'开关状态已变化，请刷新后重试。');
              if (status === 'disconnected') {
                return reject(409, '请在 Codex 设置中启用 IdeaLoom 插件和两个 Hook。');
              }
              let connect = detectConnect();
              if (!connect.path) return reject(409, '请先安装 IdeaLoom Connect。');
              if (connect.outdated) {
                if (!connect.installable) return reject(409, '请更新 IdeaLoom Connect。');
                // Last-resort upgrade if the page skipped the preflight install.
                const job = startSetupInstall('connect');
                while (job.state === 'running') await new Promise(resolve => setTimeout(resolve, 400));
                if (job.state !== 'done') {
                  return reject(409, job.error || '请更新 IdeaLoom Connect。');
                }
                connect = detectConnect();
                if (!connect.path || connect.outdated) return reject(409, '请更新 IdeaLoom Connect。');
              }
              const contents = join(connect.path, 'Contents');
              const plist = await readFile(join(contents,'Info.plist'),'utf8');
              if (!plist.includes('<key>IdeaLoomRestoreHooks</key>')) return reject(409, '请更新 IdeaLoom Connect。');
              if (client === 'grok-build' && !plist.includes('<key>IdeaLoomGrokBuild</key>')) {
                return reject(409, '请更新 IdeaLoom Connect 或复制 Grok Build 接入指令。');
              }
              if (client === 'claude-code' && !plist.includes('<key>IdeaLoomClaudeCode</key>')) {
                return reject(409, '请更新 IdeaLoom Connect 或复制 Claude Code 接入指令。');
              }
              const {stdout} = await execFileAsync(join(contents,'MacOS','IdeaLoomConnect'), ['--inline',restore ? 'codex-restore' : client],
                {timeout:300000,maxBuffer:16384});
              const result = JSON.parse(stdout);
              if (result.cancelled) return response.end(JSON.stringify({cancelled:true}));
              if (result.configured !== true) return reject(409, typeof result.error === 'string' ? result.error.slice(0,240) : '连接失败');
              return response.end(JSON.stringify({configured:true}));
            } catch {
              return reject(409, '无法运行 IdeaLoom Connect，请重试。');
            } finally { activeConnect.delete(client); }
          }
          let url;
          if (target === 'deepseek') url = 'dsh://open';
          else {
            const prompt = payload?.prompt;
            if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 8000) {
              return reject(400, '新对话指令无效。');
            }
            url = `codex://threads/new?prompt=${encodeURIComponent(prompt)}`;
          }
          try {
            await openExternalUrl(url);
          } catch {
            return reject(409, '无法打开对应客户端，请确认已安装后重试。');
          }
          response.end(JSON.stringify({ opened: true }));
          return;
        }
        if (connectClick) {
          const allowedOrigin = request.headers.origin === origin
            || (localBridge && trustedConnectOrigins.has(request.headers.origin));
          const allowedSite = request.headers['sec-fetch-site'] === 'same-origin'
            || (localBridge && request.headers['sec-fetch-site'] === 'cross-site');
          if (!allowedOrigin || request.headers['content-type'] !== 'application/json' || !allowedSite) {
            return reject(403, '仅允许本机图谱发起连接。');
          }
          request.resume();
          const privateDir = dirname(database);
          const restore = pathname.endsWith('/codex/restore-click');
          const codex = restore || pathname.endsWith('/codex/click');
          const stateFile = join(privateDir,codex ? 'codex-plugin.json' : 'dsh-native-status.json');
          if (!existsSync(stateFile)) return response.writeHead(204).end();
          const state = JSON.parse(await readFile(stateFile,'utf8'));
          const activation = codex ? state.enabled && state.argsHash : state.installedAt;
          if (!activation) return response.writeHead(204).end();
          const target = join(privateDir,restore ? 'codex-restore-connect-click.json' : codex ? 'codex-connect-click.json' : 'deepseek-connect-click.json');
          const tmp = target + '.' + randomUUID();
          try {
            await writeFile(tmp,JSON.stringify({time:Date.now(),activation}),{flag:'wx',mode:0o600});
            await rename(tmp,target);
          } finally { await rm(tmp,{force:true}); }
          return response.writeHead(204).end();
        }
        if (setupHistory) {
          if (request.headers.origin !== origin || request.headers['content-type'] !== 'application/json')
            return reject(403, '仅允许同源页面启用历史。');
          request.resume();
          enableHistory(database,resolve(directory));
          return response.end(JSON.stringify({ready:true}));
        }
        if (settings && request.method !== 'POST') {
          const current = existsSync(database) ? suggestionSettings(database,directory) : {enabled:true,version:0};
          return response.end(request.method === 'HEAD' ? undefined : JSON.stringify(current));
        }
        if (topicAction || settings) {
          if (request.method !== 'POST') return response.writeHead(405).end(JSON.stringify({ error: '请使用 POST 修改主题。' }));
          if (request.headers.origin !== origin
            || !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
            return response.writeHead(403).end(JSON.stringify({ error: '仅允许本机图谱页面修改主题。' }));
          }
          const limit = 4096;
          if (Number(request.headers['content-length']) > limit) {
            request.resume();
            return response.writeHead(413).end(JSON.stringify({ error: '请求内容过大。' }));
          }
          let size = 0;
          const chunks = [];
          for await (const chunk of request) {
            size += chunk.length;
            if (size <= limit) chunks.push(chunk);
          }
          if (size > limit) return response.writeHead(413).end(JSON.stringify({ error: '请求内容过大。' }));
          let payload;
          try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
          catch { return response.writeHead(400).end(JSON.stringify({ error: '请求需为有效 JSON。' })); }
          if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return response.writeHead(400).end(JSON.stringify({ error: '请求需为 JSON 对象。' }));
          }
          if (settings) {
            if (Object.keys(payload).some(k => k !== 'enabled' && k !== 'version')) return reject(400,'设置值无效。');
            return response.end(JSON.stringify(suggestionSettings(database,directory,payload)));
          }
          const store = openCaptureStore(database);
          try {
            const topic = store.editTopic(topicAction[1], directory, payload.baseRevision, topicAction[2], payload.title);
            store.flush(directory);
            cache.clear();
            loading = undefined;
            response.end(JSON.stringify(topicAction[2] === 'remove' ? { removed: true } : { topic: viewOf(topic) }));
          } finally { store.close(); }
          return;
        }
        if (removal) {
          if (request.method !== 'POST') return response.writeHead(405).end(JSON.stringify({ error: '请确认后移除连接。' }));
          if (request.headers.origin !== origin
            || !/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
            return response.writeHead(403).end(JSON.stringify({ error: '仅允许本机图谱页面移除连接。' }));
          }
          const store = openCaptureStore(database);
          try {
            const result = store.removeConnection(removal[1], directory);
            if (!result) return response.writeHead(404).end(JSON.stringify({ error: '连接不存在或不属于当前图谱。' }));
            store.flush();
            cache.clear();
            loading = undefined;
            response.end(JSON.stringify({ removed: true, removedIds: result.removedIds }));
          } finally { store.close(); }
          return;
        }
        const history = /^\/api\/topics\/([a-f0-9]{24})\/history$/.exec(pathname);
        if (history && !publicOrigin) {
          const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
          if (!Number.isSafeInteger(before) || before < 1) return reject(400, '修订号无效');
          const db = new DatabaseSync(database, {readOnly:true});
          try {
            db.exec('BEGIN');
            const record = db.prepare("SELECT snapshot FROM projects WHERE id=? AND directory=? AND json_extract(snapshot,'$.scope')='topic' AND json_extract(snapshot,'$.topicRemoved') IS NOT 1").get(history[1],resolve(directory));
            if (!record) return reject(404, '主题不可用');
            const ready = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conclusion_history'").get();
            const rows = ready ? db.prepare('SELECT * FROM conclusion_history WHERE topic=? AND revision<? ORDER BY revision DESC LIMIT 11').all(history[1],before) : [];
            const changes = rows.slice(0,10).map(row => {
              const previous = JSON.parse(row.previous), current = JSON.parse(row.current);
              const old = new Map(previous.cards.map(c => [c.id,c]));
              const next = new Map(current.cards.map(c => [c.id,c]));
              const cards = [...new Set([...old.keys(),...next.keys()])].filter(id =>
                JSON.stringify(old.get(id)) !== JSON.stringify(next.get(id))).map(id => ({before:old.get(id),after:next.get(id)}));
              return {revision:row.revision,changed:row.changed,reason:row.reason,cards,
                ...(previous.summary !== current.summary && {summary:[previous.summary,current.summary]})};
            }).filter(change => change.summary || change.cards.length);
            response.end(request.method === 'HEAD' ? undefined : JSON.stringify({ready,changes,
              next:rows.length>10 ? rows[9].revision : null}));
          } finally { db.close(); }
          return;
        }
        if (pathname === '/api/viewer') {
          // Local clients may verify the Node.js runtime; public origins stay
          // version-neutral. Installation details live behind /api/setup.
          const service = { instance, protocol: viewerProtocol };
          if (!publicOrigin) service.node = process.versions.node;
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify(service));
          return;
        }
        if (pathname === '/api/setup' && !publicOrigin) {
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify({
            node: await detectNode(),
            connect: detectConnect(),
            install: setupInstall,
          }));
          return;
        }
        if (pathname === '/api/connection-status' && !publicOrigin) {
          loading ??= readGraph().finally(() => { loading = undefined; });
          const {records, failedIds, canRestore} = await loading;
          const connected = records.filter(r => r.scope === 'harness' && !r.removed && !failedIds.includes(r.id)
            && ['captured', 'connected'].includes(r.status) && r.saveMode !== 'manual' && setupHosts.has(r.harness))
            .map(r => r.harness);
          const failed = records.filter(r => r.scope==='harness' && !r.removed && !failedIds.includes(r.id)
            && (r.status==='error' || r.hookDisabled) && setupHosts.has(r.harness)).map(r=>r.harness);
          const waiting = records.filter(r => r.scope === 'harness' && !r.removed && !failedIds.includes(r.id)
            && ['configured', 'capturing'].includes(r.status) && r.saveMode !== 'manual' && setupHosts.has(r.harness))
            .map(r=>r.harness);
          const organizeFailed = records.filter(r => r.scope === 'harness' && !r.removed && !failedIds.includes(r.id)
            && r.status === 'organize_failed' && r.saveMode !== 'manual' && setupHosts.has(r.harness))
            .map(r => r.harness);
          const result = url.searchParams.get('detail')==='1' ? {connected,failed,
            ...(waiting.length && {waiting}), ...(organizeFailed.length && {organizeFailed}),
            ...(records.some(r=>r.hookDisabled) && {hooksOff:true}),
            ...(canRestore && {canRestore:true,hooksOff:true})} : [...new Set(connected)];
          response.end(request.method === 'HEAD' ? undefined : JSON.stringify(result));
          return;
        }
        if (pathname !== '/api/loom') return reject(404, '接口不存在，请刷新页面；仍失败时更新并重启本机图谱服务。');
        loading ??= readGraph().finally(() => { loading = undefined; });
        const { body, etag } = await loading;
        response.setHeader('ETag', etag);
        if (request.headers['if-none-match'] === etag) response.writeHead(304).end();
        else response.end(request.method === 'HEAD' ? undefined : body);
        return;
      }

      // Legacy /docs/asset links and clean docs URLs share the root release,
      // never a nested directory (nor a second API namespace).
      const file = pathname === '/' ? 'index.html'
        : pathname === '/docs' || pathname === '/docs/' ? 'docs.html'
          : pathname.startsWith('/docs/') ? pathname.slice('/docs/'.length) : pathname.slice(1);
      // Older clients and saved direct links still use the original preview URL.
      if (file === 'IdeaLoom-macOS-preview.zip') {
        return response.writeHead(308, { Location: basePath + '/IdeaLoom-macOS-preview.dmg' }).end();
      }
      const binary = releaseDownloads.has(file);
      if (!binary && file !== 'SHA256SUMS'
        && !/^(?:en\/)?[a-z0-9-]+\.(html|m?js|css|svg|txt|json)$/.test(file)) {
        return response.writeHead(404).end();
      }
      let body = file === 'sw.js' ? retireWorker : await readFile(join(web, file));
      if (pathname === '/docs' || pathname === '/docs/') {
        // Sources have no base element and deny base-uri. Adapt only clean docs
        // URLs, keeping relative resources at the application root. Named release
        // files (including /docs/docs.html) must retain their SHA256SUMS bytes.
        body = body.toString('utf8').replace(/base-uri\s+'none'/gi, "base-uri 'self'")
          .replace(/<head\b[^>]*>/i, match => `${match}\n  <base href="${basePath}/">`)
          // A root base also changes fragment-only navigation. Keep all docs
          // anchors on the document rather than sending them to the viewer.
          .replace(/\bhref=(["'])#([^"']*)\1/gi, (_, quote, fragment) =>
            `href=${quote}${basePath}/docs#${fragment}${quote}`);
      }
      const type = file.endsWith('.dmg') ? 'application/x-apple-diskimage'
        : file.endsWith('.zip') ? 'application/zip' : binary ? 'application/gzip' : file === 'SHA256SUMS' ? 'text/plain' : types[file.split('.').at(-1)];
      response.writeHead(200, { 'Content-Type': binary ? type : `${type}; charset=utf-8`, 'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff', ...(binary && { 'Content-Length': body.length, 'Content-Disposition': `attachment; filename="${file}"` }) });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (settings) {
        reject(error.status ?? 500,error.status ? error.message : '灵感建议设置暂不可用。');
      } else if (topicAction) {
        const status = error.status ?? (error.code === 'ENOENT' ? 404 : 500);
        response.writeHead(status).end(JSON.stringify({ error: status === 500 ? '主题修改失败，请稍后重试。' : error.message,
          ...(error.topic && { topic: viewOf(error.topic) }) }));
      } else if (removal || pathname.startsWith('/api/')) {
        reject(error.code === 'ENOENT' ? 404 : 500, removal
          ? '移除连接失败，请稍后重试；若持续失败，请检查本机图谱服务与存储权限。'
          : '图谱接口暂不可用，请稍后重试。');
      } else response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  });
  return server.listen(port, host);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [port, directory, web] = process.argv.slice(2);
  startViewer({ port: Number(port), directory, web });
}
