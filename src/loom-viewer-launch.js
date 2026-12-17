import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { viewerInstance, viewerProtocol } from './loom-viewer-server.js';

const server = fileURLToPath(new URL('loom-viewer-server.js', import.meta.url));

export async function ensureViewer(directory, web) {
  if (!existsSync(join(web, 'index.html'))) return;
  const instance = viewerInstance(directory);
  const port = Number(process.env.IDEALOOM_VIEWER_PORT ?? 4185);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('图谱端口配置无效。');
  const url = `http://127.0.0.1:${port}/`;
  const probe = async () => {
    let response;
    try {
      response = await fetch(new URL('api/viewer', url), { redirect: 'manual', signal: AbortSignal.timeout(1200) });
    } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return false;
      throw new Error(`无法确认本机图谱端口 ${port} 的状态。`);
    }
    const service = response.ok && await response.json().catch(() => null);
    // Protocol 10 still serves the v9 viewer links. Never attach to another graph.
    if (service?.instance !== instance || !(service.protocol === viewerProtocol ||
        (viewerProtocol === 9 && service.protocol === 10))) {
      throw new Error(`端口 ${port} 已被其他服务或不兼容的图谱占用。`);
    }
    return true;
  };
  if (await probe()) return url;
  const child = spawn(process.execPath, [server, String(port), directory, web], { detached: true, stdio: 'ignore' });
  let stopped = false;
  child.on('error', () => { stopped = true; });
  child.on('exit', () => { stopped = true; });
  child.unref();
  for (let attempt = 0; attempt < 15; attempt++) {
    await setTimeout(80);
    if (await probe()) return url;
    if (stopped) break;
  }
  throw new Error(`本机图谱服务无法在端口 ${port} 启动。`);
}

export function openViewer(url) {
  const program = { darwin: 'open', win32: 'explorer.exe', linux: 'xdg-open' }[process.platform];
  if (!program || !url) return;
  const child = spawn(program, [url], { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
