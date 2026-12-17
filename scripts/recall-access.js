import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { changeGrant } from '../src/recall.js';

const [action,reader,owner] = process.argv.slice(2);
if (!['allow','revoke'].includes(action) || process.argv.length !== 5
  || ![reader,owner].every(h => ['codex','deepseek-harness'].includes(h)) || reader === owner) {
  throw new Error('用法：node scripts/recall-access.js allow|revoke <读取方> <主题所属方>');
}
const file = join(resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(),'.idealoom')), 'capture.sqlite');
const graph = resolve(process.env.IDEALOOM_DATA_DIR ?? join(homedir(),'IdeaLoom'));
if (action === 'allow') {
  if (!process.stdin.isTTY) throw new Error('请由用户在本机终端确认跨宿主读取。');
  const prompt = createInterface({input:process.stdin,output:process.stdout});
  try {
    const answer = await prompt.question(`允许 ${reader} 及其模型按需读取 ${owner} 已发布主题的标题、卡片片段（含显式请求的归档）？范围 ${graph}，持续到撤销或断开。输入 YES 确认：`);
    if (answer !== 'YES') throw new Error('未授权。');
  } finally { prompt.close(); }
}
changeGrant(file,graph,reader,owner,action==='allow');
console.log(action==='allow' ? '已允许单向检索。' : '已撤销单向检索。');
