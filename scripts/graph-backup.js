import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { backupGraph, restoreGraph } from '../src/graph-backup.js';

const [action,file,root] = process.argv.slice(2);
if (action === 'backup' && file && process.argv.length === 4) {
  const filename = join(resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(),'.idealoom')), 'capture.sqlite');
  const graph = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(),'IdeaLoom'));
  console.log(backupGraph(filename,graph,resolve(file)));
} else if (action === 'restore' && file && root && process.argv.length === 5) {
  console.log(restoreGraph(resolve(file),resolve(root)));
} else throw new Error('用法：backup <新备份文件> 或 restore <备份文件> <新隔离目录>');
