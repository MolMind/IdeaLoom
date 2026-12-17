// Replay only the supplied fictional conversations, in disposable stores. This
// exercises the real Codex classifier without installing hooks or publishing to a user's graph.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRetention } from '../integrations/dsh-native/planner.js';
import { codexPath, runCodexExtraction } from '../src/codex-runtime.js';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';

const scenarios = JSON.parse(await readFile(new URL('../test/fixtures/retention-conversations.json', import.meta.url)));
const [only] = process.argv.slice(2);
if (only && !scenarios.some(scenario => scenario.session === only)) throw new Error('请选择样本中的会话名称。');
const executable = codexPath({ includeDesktop: true });

// Titles and graph layout can legitimately differ between models. Check the
// evidence and topic boundaries the user should still find in every replay.
function verifyCanvas(session, canvases, trace) {
  const cards = canvases.flatMap(canvas => canvas.cards);
  const supported = (card, ...references) => references.every(ref => card.sources.includes(ref));
  const checks = { '逐轮动作符合预期': trace.every(t => t.action === t.expected),
    '结束时没有遗留暂候': trace.at(-1).holds.length === 0 };
  if (session === 'short-replies') {
    checks['试行选择接续原选项'] = canvases.length === 1 &&
      cards.some(c => c.confirmation === 'confirmed' && supported(c, 't1/assistant', 't3/user'));
    checks['用户确认了助手提出的验收用例'] =
      cards.some(c => c.confirmation === 'confirmed' && supported(c, 't4/assistant', 't5/user'));
  } else if (session === 'draft-recovery') {
    checks['同一主题保留原假设与反例的来源'] = canvases.length === 1 &&
      cards.some(c => supported(c, 't1/user')) && cards.some(c => supported(c, 't3/user'));
    checks['排查方向有用户决定作为依据'] = cards.some(c => c.confirmation === 'confirmed' && supported(c, 't4/user'));
  } else {
    const policy = canvases.find(c => c.title === '展品使用约定');
    const exhibit = canvases.find(c => c !== policy);
    checks['两条暂候分别晋级与清除'] =
      trace.map(t => t.holds.length).join(',') === '1,2,1,0,0' && trace[2].cleared === 1 && trace[3].cleared === 1;
    checks['试听方案有跨轮依据'] = !!exhibit?.cards.some(c => supported(c, 't1/user', 't3/user'));
    checks['长期约定接回已有主题并关联试听'] = canvases.length === 2 &&
      !!policy?.cards.some(c => supported(c, 't5/user')) && !!exhibit &&
      (policy.links.some(l => l.to === exhibit.title) || exhibit.links.some(l => l.to === policy.title));
  }
  return checks;
}

async function replay(scenario) {
  const dir = await mkdtemp(join(tmpdir(), 'idealoom-sample-'));
  const store = openCaptureStore(join(dir, 'capture.sqlite'));
  const connection = loomConnection('codex');
  const { id } = connection;
  const display = join(dir, 'graph');
  try {
    store.attach(connection, display);
    // The third conversation explicitly refers to this pre-existing topic.
    if (scenario.session === 'street-exhibit') {
      const source = { session: 'setup', turn: 'seed', from: 'user', quote: '展品入库时登记素材来源。' };
      const node = { id: 'source-record', title: '登记素材来源', type: '约定', detail: source.quote,
        source, confirmation: 'confirmed', position: { x: 0, y: 0 } };
      store.publishGraph(id, [{ id: null, baseRevision: 0, links: [], canvas: {
        title: '展品使用约定', summary: source.quote, nodes: [node], relations: [],
      } }]);
    }
    store.flush();
    const trace = [];
    for (const [index, pair] of scenario.turns.entries()) {
      const job = { session: scenario.session, turn: 't' + (index + 1), prompt: pair.user, answer: pair.assistant };
      const graph = store.graph(id, undefined, job.session);
      let calls = 0;
      const extract = async (...args) => {
        calls++;
        return runCodexExtraction(executable, process.env.IDEALOOM_CODEX_MODEL, ...args);
      };
      let action, error;
      let cleared = 0;
      try {
        const plan = await planRetention(extract, graph, topic => store.graph(id, topic).snapshot, job);
        store.publishGraph(id, plan.topics, undefined, plan);
        store.flush();
        cleared = plan.clearHolds.length;
        action = plan.topics.length || plan.overviewLinks.length ? '归档' : plan.holds.length ? '暂候' : '跳过';
      } catch (e) {
        error = e.message;
        action = '未完成';
      }
      const holds = store.graph(id, undefined, job.session).holds.map(h => h.clue);
      trace.push({ turn: job.turn, expected: pair.expected, action, calls, holds, cleared, ...(error && { error }) });
      console.error(scenario.session, job.turn, action, '暂候', holds.length, error ?? '');
    }
    const topics = store.graph(id).topics;
    const canvases = await Promise.all(topics.map(async topic => {
      const {canvas, links} = JSON.parse(await readFile(join(display, 'loom-' + topic.id + '.json')));
      return { title: canvas.title, summary: canvas.summary, cards: canvas.nodes.map(n => ({ id: n.id, title: n.title,
        type: n.type, confirmation: n.confirmation, sources: [n.source,...(n.evidence ?? [])].map(s => s.turn + '/' + s.from) })),
        relations: canvas.relations, links: links.map(l => ({ to: topics.find(t => t.id === l.to)?.title, kind: l.kind })) };
    }));
    return { sample: scenario.session, turns: trace, canvases, checks: verifyCanvas(scenario.session, canvases, trace) };
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const results = await Promise.all(scenarios.filter(s => !only || s.session === only).map(replay));
console.log(JSON.stringify(results, null, 2));
if (results.some(s => !Object.values(s.checks).every(Boolean))) process.exitCode = 1;
