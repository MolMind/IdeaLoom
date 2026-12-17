import { createHash } from 'node:crypto';
import { homedir, hostname } from 'node:os';
import { snapshotFormat } from '../public/snapshot.js';

export function localDevice() {
  const host = hostname();
  return {
    id: createHash('sha256').update(JSON.stringify([host, homedir()])).digest('hex').slice(0, 24),
    name: host.slice(0, 140) || '本机',
  };
}

export function loomConnection(harness) {
  const device = localDevice();
  const id = createHash('sha256').update(JSON.stringify(['loom', device.id, harness])).digest('hex').slice(0, 24);
  return { id, harness, device, project: '全局归档', scope: 'harness', format: snapshotFormat,
    version: 1, revision: 0, canvas: null };
}
