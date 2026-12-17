// Optional, metered real-model check. Never installs hooks or opens the live graph.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { planGraph } from '../src/viewer-plan.js';
import { codexPath } from '../src/codex-runtime.js';
import { loomConnection } from '../src/viewer-device.js';

const cli = codexPath({includeDesktop:true});
const root = mkdtempSync(join(tmpdir(),'idealoom-suggestions-replay-'));
const store = openCaptureStore(join(root,'capture.sqlite'));
const connection = loomConnection('codex');
const id = connection.id;
try {
  store.attach(connection,join(root,'graph'));
  async function capture(turn,prompt,answer) {
    const job = {session:'fictional_exhibition',turn,prompt,answer};
    const graph = store.graph(id,undefined,job.session);
    const batch = await planGraph(cli,null,graph,key=>store.graph(id,key).snapshot,job);
    const result = store.publishGraph(id,batch.topics,undefined,batch);
    store.flush();
    console.log(JSON.stringify({turn,changes:result.topics.map(topic => ({
      title:topic.canvas.title, summary:topic.canvas.summary, cards:topic.canvas.nodes.map(n=>n.title),
      suggestions:topic.suggestions?.map(({level,title,status,trial})=>({level,title,status,trial})),
    }))}));
    return result.topics;
  }
  const initial = await capture('first',
    '我们决定蓝杉展览周末先试分时预约，排队目标是十分钟内。这次平均等了八分钟，但有访客反映等了半小时。暂时没有分时段数据。',
    '已记录本次试行与观众反馈，个别访客的等候时间还需要核实。');
  const topic = initial.find(t=>t.suggestions?.length);
  if (!topic) throw new Error('本次没有生成可供后续回放的建议。');
  const idea = topic.suggestions[0];
  const next = await capture('second','蓝杉展览就采纳「'+idea.title+'」这个建议，周六试一次。','好的，效果等试行后再判断。');
  const current = next.find(t=>t.id === topic.id);
  if (!current?.suggestions.some(s=>s.id === idea.id && s.status === 'adopted')
    || !current.canvas.nodes.some(n=>n.id===idea.id && n.confirmation==='confirmed')) throw new Error('未识别原建议的采纳。');
} finally {
  store.close();
  rmSync(root,{recursive:true,force:true});
}
