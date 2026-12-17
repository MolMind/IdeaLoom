import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { snapshotFormat, snapshotLimit } from '../public/snapshot.js';
import { openCaptureStore } from './viewer-capture-store.js';
import { localDevice, loomConnection } from './viewer-device.js';
import { ensureViewer, openViewer } from './loom-viewer-launch.js';

const [action, harness, path, input] = process.argv.slice(2);

try {
  if (action === 'recall') {
    if (path !== '-' || process.argv.length !== 5 || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(harness ?? '')) throw new Error('用法：recall <Harness> -');
    const { recall } = await import('./recall.js');
    const privateDir = resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom'));
    const graph = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      if ((size += chunk.length) > 4096) throw new Error('检索参数无效。');
      chunks.push(chunk);
    }
    let request;
    try { request = JSON.parse(Buffer.concat(chunks)); } catch { throw new Error('检索参数无效。'); }
    const result = recall(join(privateDir, 'capture.sqlite'), graph, harness, request);
    console.log(JSON.stringify(result));
  } else await run();
} catch (error) {
  console.error(action === 'recall' && !/^(未连接或未授权读取图谱。|检索参数无效。|用法：recall <Harness> -)$/.test(error.message)
    ? '本机图谱读取失败。' : error.message);
  process.exitCode = error.code === 'RETENTION_CONFLICT' ? 75 : 1;
}

async function run() {
  const legacy = action === 'usage' || action === 'context' ? false : action === 'publish' ? Boolean(input) : Boolean(path && isAbsolute(path));
  const validTarget = action === 'usage' ? path === undefined || path === '-'
    : action === 'context' ? Boolean(path && /^[a-zA-Z0-9_-]{1,80}$/.test(path))
    : legacy ? Boolean(path) : action === 'publish' ? Boolean(path)
      : action === 'read' ? path === undefined || /^[a-f0-9]{24}$/.test(path) : path === undefined;
  if (!['attach', 'read', 'context', 'publish', 'detach', 'usage'].includes(action) ||
      !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(harness ?? '') || !validTarget ||
      (input && action !== 'publish') || process.argv.length > 6) {
    throw new Error('用法：attach|detach <Harness>，read <Harness> [主题 ID]，context <Harness> <会话 ID>，publish <Harness> <发布文件或 ->，usage <Harness> [-]（从 stdin 读取）');
  }
  const privateDirectory = resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom'));
  const directory = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(), 'IdeaLoom'));
  const relativePrivate = relative(directory, privateDirectory);
  if (!(relativePrivate === '..' || relativePrivate.startsWith('..' + sep) || isAbsolute(relativePrivate))) {
    throw new Error('请选择独立的展示目录，不能包含 IdeaLoom 的私有队列目录。');
  }
  let payload;
  if (action === 'publish' || action === 'usage') {
    const filename = action === 'usage' ? '-' : input ?? path;
    const data = readFileSync(filename === '-' ? 0 : filename);
    if (data.length > snapshotLimit) throw new Error('发布文件过大。');
    payload = JSON.parse(data);
  }
  const store = openCaptureStore(join(privateDirectory, 'capture.sqlite'));
  try {
    let result;
    if (legacy) {
      const project = realpathSync(path);
      const device = localDevice();
      const id = createHash('sha256').update(JSON.stringify([device.id, harness, project])).digest('hex').slice(0, 24);
      const initial = {
        format: snapshotFormat, version: 1, id, project: basename(project).slice(0, 140) || project, harness, device,
        status: 'connected', revision: 0, canvas: null,
      };
      result = store.external(action, initial, directory, payload);
      if (action !== 'read') store.publish(id);
    } else {
      const connection = loomConnection(harness);
      if (action === 'attach') result = store.attach(connection, directory);
      else if (action === 'read') result = store.graph(connection.id, path);
      else if (action === 'context') result = store.graph(connection.id, undefined, path);
      else if (action === 'detach') result = store.detach(connection.id);
      else if (action === 'usage') result = store.recordUsage(connection.id, payload);
      else result = store.publishGraph(connection.id, payload?.topics, undefined, payload);
      if (action !== 'read' && action !== 'context') store.flush();
      if (action === 'attach' || action === 'publish') {
        const viewerUrl = await ensureViewer(result.directory, join(privateDirectory, 'viewer-web'));
        if (viewerUrl) result.viewerUrl = viewerUrl;
        if (action === 'attach' && process.env.IDEALOOM_NO_OPEN !== '1') openViewer(viewerUrl);
      }
    }
    console.log(JSON.stringify(result, null, 2));
  } finally {
    store.close();
  }
}
