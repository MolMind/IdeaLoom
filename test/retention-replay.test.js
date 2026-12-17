import test from 'node:test';
import { compareReading } from '../scripts/compare-reading.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planRetention } from '../integrations/dsh-native/planner.js';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';

const scenarios = JSON.parse(readFileSync(new URL('./fixtures/retention-conversations.json', import.meta.url)));
const policyTitle = '展品使用约定';
const policyNode = { id: 'materials', title: '保留展品素材来源', type: '约定', detail: '登记展品素材来源。',
  confirmation: 'confirmed', position: { x: 0, y: 0 },
  source: { session: 'seed', turn: 'seed', from: 'user', quote: '登记展品素材来源。' } };

function expectedDecision(scenario, index, input, graph) {
  const answer = { topics: [], holds: [], clearHolds: [], overviewLinks: [] };
  const idOf = title => graph.topics.find(topic => topic.title === title)?.id ?? null;
  const ref = (i, from) => ({ session: scenario.session, turn: 't' + (i + 1), from, quote: scenario.turns[i][from] });
  const edits = (title = scenario.topic) => {
    const topic = { id: idOf(title), title, summary: '', reason: title, nodes: [], removeNodes: [],
      addRelations: [], removeRelations: [], addLinks: [], removeLinks: [], moves: [], resolves: [] };
    answer.topics.push(topic);
    return topic;
  };
  function card(topic, id, type, title, from, x, evidence = [], confirmed = false) {
    topic.nodes.push({ id, type, title, detail: title, source: ref(index, from), evidence,
      confirmation: confirmed ? 'confirmed' : 'suggested', position: { x, y: 0 } });
  }
  const relate = (topic, from, kind, to) => topic.addRelations.push({ id: from + '-' + to, from, kind, to });
  switch (scenario.session) {
    case 'short-replies': {
      if (index === 1) break;
      const change = edits();
      if (index === 0) {
        change.summary = '比较只看用户输入与同时看问答双方。';
        card(change, 'a', '备选', '只看用户输入', 'assistant', 0);
        card(change, 'b', '备选', '同时看用户输入和助手回复', 'assistant', 380);
        relate(change, 'a', '与之对照', 'b');
      } else if (index === 2) {
        change.summary = '先试双方筛选，单边筛选作对照。';
        card(change, 'a', '对照', '只看用户输入作为对照', 'user', 0, [ref(0,'assistant')], true);
        card(change, 'b', '试行', '试行同时看问答双方', 'user', 380, [ref(0,'assistant')], true);
      } else if (index === 3) {
        card(change, 'example', '候选用例', '用户致谢、助手补充适用条件', 'assistant', 760);
        relate(change, 'example', '检验', 'b');
      } else {
        card(change, 'example', '验收用例', '致谢轮保留助手新增的适用条件', 'user', 760, [ref(3,'assistant')], true);
      }
      break;
    }
    case 'draft-recovery': {
      if (index === 1 || index === 4) break;
      const change = edits();
      if (index === 0) {
        change.summary = '怀疑仅断网才丢草稿，可由联网反例检验。';
        card(change, 'hypothesis', '待验证假设', '仅断网才丢草稿', 'user', 0);
      } else if (index === 2) {
        change.summary = '联网也出现过丢失，根因待查。';
        card(change, 'hypothesis', '已被反例推翻', '仅断网才丢草稿的假设被推翻', 'user', 0, [ref(0,'user')]);
        card(change, 'observation', '用户记录', '联网强退后为空，正常退出后仍有草稿', 'user', 360);
        relate(change, 'observation', '反驳', 'hypothesis');
      } else {
        change.summary = '先区分强退前写入与重启后读回。';
        card(change, 'next-test', '排查方向', '对比强退前磁盘草稿和重启后的读回结果', 'user', 720, [], true);
        relate(change, 'observation', '促成改查', 'next-test');
      }
      break;
    }
    case 'street-exhibit': {
      if (index < 2) {
        const warm = index === 1;
        answer.holds.push({ id: null, clue: warm ? '色温调整' : '老街展的街坊味', gap: warm ? '哪处调暖' : '用什么素材，如何观察',
          cues: warm ? ['暖色','颜色'] : ['老街展','修鞋摊','街坊'], topicIds: [], from: 'user', quote: input.user });
      } else if (index === 2) {
        const old = input.holds.find(h => h.clue.includes('街坊'));
        assert.ok(old,'the original exhibit idea must be recalled');
        const change = edits();
        change.resolves = [old.id];
        change.summary = '比较招呼声和无字照片帮助辨认摊位的效果，待测。';
        card(change,'voice','候选方案','修鞋师傅的招呼声可能帮助辨认摊位','user',0,[ref(0,'user')]);
        card(change,'compare','验证方法','两组各五人，比较认出修鞋摊的人数','user',380);
        relate(change,'compare','用于验证','voice');
      } else if (index === 3) {
        const old = input.holds.find(h => h.clue === '色温调整');
        assert.ok(old,'only the warm colour thought should remain');
        answer.clearHolds.push({ id: old.id, reason:'withdrawn', from:'user', quote: '暖色那句先放下', topicId:null, nodeId:null });
      } else {
        const change = edits(policyTitle);
        change.summary = '登记展品来源，对外播放现场录音须取得摊主同意。';
        card(change,'consent','播放约定','公开播放前取得摊主同意','user',380,[],true);
        answer.overviewLinks.push({ from:idOf(policyTitle), to:idOf(scenario.topic),kind:'约束公播',quote:input.user });
      }
      break;
    }
  }
  return answer;
}

async function replay(t,harness,output) {
    const dir = mkdtempSync(join(tmpdir(),'idealoom-retention-replay-'));
    const store = openCaptureStore(join(dir,'private','capture.sqlite'));
    t.after(() => { store.close(); rmSync(dir,{recursive:true,force:true}); });
    const connection = loomConnection(harness);
    const display = join(dir,'display');
    store.attach(connection,display);
    store.publishGraph(connection.id,[{id:null,baseRevision:0,links:[],canvas:{title:policyTitle,summary:'登记展品素材来源。',nodes:[policyNode],relations:[]}}]);

    for (const scenario of scenarios) {
      const expectedHolds = scenario.session === 'street-exhibit' ? [1,2,1,0,0] : [0,0,0,0,0];
      for (const [index, dialogue] of scenario.turns.entries()) {
        const job = {session:scenario.session,turn:'t'+(index+1),prompt:dialogue.user,answer:dialogue.assistant};
        const context = () => store.graph(connection.id,undefined,job.session);
        const graph = context();
        const readTopic = id => store.graph(connection.id,id).snapshot;
        const plan = await planRetention(async (_schema,_policy,input) => expectedDecision(scenario,index,input,graph),graph,readTopic,job);
        store.publishGraph(connection.id,plan.topics,undefined,plan);
        store.flush();
        const after = context();
        if (output) for (const topic of after.topics) {
          output.push(JSON.parse(readFileSync(join(display,'loom-'+topic.id+'.json'))));
        }
        assert.equal(after.holds.length,expectedHolds[index],scenario.session + '/' + job.turn);
        const changed = after.topics.some(topic => topic.revision !== graph.topics.find(old => old.id === topic.id)?.revision);
        assert.equal(changed,dialogue.expected === '归档',scenario.session + '/' + job.turn);
      }
    }

    const topics = store.graph(connection.id).topics;
    assert.equal(topics.length,4);
    const snapshot = title => JSON.parse(readFileSync(join(display,'loom-'+topics.find(t => t.title === title).id+'.json')));
    const short = snapshot('短句筛选'), draft = snapshot('离线草稿恢复'), street = snapshot('老街展试听'), policy = snapshot(policyTitle);
    assert.equal(short.canvas.nodes.length,3);
    assert.deepEqual(short.canvas.nodes.map(n => n.confirmation),['confirmed','confirmed','confirmed']);
    assert.ok(short.canvas.nodes.find(n => n.id === 'b').evidence.some(e => e.turn === 't1'));
    assert.equal(draft.canvas.nodes.find(n => n.id === 'hypothesis').type,'已被反例推翻');
    assert.equal(draft.canvas.relations.length,2);
    assert.equal(street.canvas.nodes.length,2);
    assert.ok(street.canvas.nodes.find(n => n.id === 'voice').evidence.some(e => e.turn === 't1'));
    assert.deepEqual(policy.links,[{to:street.id,kind:'约束公播'}]);
    assert.equal(policy.canvas.nodes.filter(n => n.id === 'consent').length,1);
    assert.doesNotMatch(JSON.stringify(street.canvas),/调暖|色温/);
}

for (const harness of ['codex','deepseek-harness']) {
  test(harness + ' · 三组共 15 轮通过规划、私有存储与图谱快照回读', t=>replay(t,harness));
}

test('Web 与 Swift 对照正文、证据和阅读关系，独立检查原生布局与连线避障',
  {skip:process.platform!=='darwin'},async t=>{
    const dir=mkdtempSync(join(tmpdir(),'idealoom-parity-'));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const records=[];
    for(const host of ['codex','deepseek-harness']) await replay(t,host,records);
    t.diagnostic(compareReading(dir,records)+' graphs including '+records.length+' captured snapshots');
  });
