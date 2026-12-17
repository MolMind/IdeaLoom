import test from 'node:test';
import assert from 'node:assert/strict';
import { planRetention } from './planner.js';

const job = {session:'s',turn:'now',prompt:'选择第二种。',answer:'根据刚才的对照继续试用。'};
const source = {session:'s',turn:'now',from:'user',quote:job.prompt};
const old = {session:'s',turn:'before',from:'user',quote:'讨论两个方案'};
const card = {id:'option',title:'第二种',detail:'正在试用',type:'方案',source,confirmation:'confirmed',position:{x:10,y:10},evidence:[]};
const canvas = {title:'筛选',summary:'比较两种方案',nodes:[{...card,source:old,confirmation:'suggested'}],relations:[]};
const topic = {id:'filter',title:'筛选',summary:canvas.summary,editable:true,revision:3,cards:canvas.nodes};
const change = delta => ({id:'filter',title:'',summary:'',reason:'更新试用状态',nodes:[],moves:[],removeNodes:[],
  addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[],...delta});
const output = delta => ({topics:[],holds:[],clearHolds:[],overviewLinks:[],...delta});
const run = (make,graph={topics:[topic]},turn=job) => planRetention(async (_schema,_prompt,input) => make(input),
  graph, async id => { assert.equal(id,topic.id); return {revision:3,canvas,links:[]}; },turn);

test('双方纯致谢本地跳过，带有新条件的回复仍交给模型', async () => {
  const noCall = () => assert.fail('unexpected extraction');
  assert.deepEqual((await run(noCall,{topics:[]},{...job,prompt:'谢谢。',answer:'不客气！'})).topics,[]);
  let calls = 0;
  await run(() => { calls++; return output({}); },{topics:[]},{...job,prompt:'谢谢。',answer:'仅离线可用。'});
  assert.equal(calls,1);
});

test('未知字段、伪造本轮或跨轮引文均不可归档', async () => {
  for (const node of [{...card,rawTranscript:'never publish'}, {...card,source:{...source,quote:'伪造'}},
    {...card,evidence:[{...old,quote:'伪造'}]}]) {
    await assert.rejects(run(() => output({topics:[change({nodes:[node]})]})),/字段|引文|证据/);
  }
});

test('空转与未被点名的冻结主题均不向模型泄露归档摘要或正文', async () => {
  const archived = {id:'finished',title:'已完成的展览预算',summary:'private summary',archived:true,editable:false,cards:[card]};
  await run(input => {
    assert.deepEqual(input.archived,[]);
    assert.ok(!JSON.stringify(input).includes(archived.title));
    return output({});
  },{topics:[topic,archived]});
  const turn = {...job,prompt:'已完成的展览预算约束筛选成本。'};
  const result = await run(input => {
    assert.deepEqual(input.archived,[{id:'finished',title:archived.title}]);
    assert.ok(!JSON.stringify(input).includes('private summary'));
    return output({overviewLinks:[{from:archived.id,to:topic.id,kind:'限制预算',quote:turn.prompt}]});
  },{topics:[topic,archived]},turn);
  assert.deepEqual(result.overviewLinks,[{from:'finished',to:'filter',kind:'限制预算'}]);
  await assert.rejects(run(() => output({topics:[change({id:'finished'})]}),{topics:[archived]},turn),/无效|归档/);
  await assert.rejects(run(() => output({topics:[change({})]}),{topics:[{...topic,editable:false}]}),/无效/);
});

test('旧卡增量更新使用实际修订，保留两个轮次的证据', async () => {
  const changeSet = await run(() => output({topics:[change({nodes:[card]})]}));
  assert.equal(changeSet.topics[0].baseRevision,3);
  assert.deepEqual(changeSet.topics[0].canvas.nodes[0].evidence,[old]);
  assert.deepEqual(changeSet.topics[0].canvas.nodes[0].source,source);
});

test('已确认决定改写和撤回需要用户原话，单独调整位置保留原来源', async () => {
  const confirmed = {...canvas,nodes:[{...canvas.nodes[0],confirmation:'confirmed'}]};
  const execute = patch => planRetention(async () => output({topics:[change(patch)]}), {topics:[topic]},
    () => ({revision:3,canvas:confirmed,links:[]}), job);
  await assert.rejects(execute({nodes:[{...card,source:{...source,from:'assistant',quote:job.answer}}]}),/用户原话/);
  await assert.rejects(execute({removeNodes:[{id:'option',quote:job.answer}]}),/用户原话/);
  const moved = await execute({moves:[{id:'option',x:18,y:49}]});
  assert.deepEqual(moved.topics[0].canvas.nodes[0],{...confirmed.nodes[0],position:{x:18,y:49}});
});

test('只有实际吸收对应早期引文的新卡才能解决暂候，未知和跨会话暂候不能清理', async () => {
  const hold = {id:'h',clue:'想试第二类',gap:'哪个对象',cues:['第二种'],topicIds:[],evidence:[old]};
  const graph = {topics:[topic],holds:[hold],holdRevision:'v1'};
  await assert.rejects(run(() => output({topics:[change({nodes:[card],resolves:['h']})]}),graph),/早期证据/);
  const result = await run(() => output({topics:[change({nodes:[{...card,evidence:[old]}],resolves:['h']})]}),graph);
  assert.deepEqual(result.clearHolds,['h']);
  assert.equal(result.holdRevision,'v1');
  await assert.rejects(run(() => output({clearHolds:[{id:'h',reason:'withdrawn',from:'user',quote:job.prompt,topicId:null,nodeId:null}]}),
    graph,{...job,session:'other'}),/唤回/);
});

test('暂候的唯一证据超出卡片容量时先修正，证据随卡片保存后才能清理', async () => {
  const hold = {id:'h',clue:'准备试用',gap:'哪个方案',cues:['第二种'],topicIds:[],evidence:[old]};
  const graph = {topics:[topic],holds:[hold]};
  const current = Array.from({length:8}, (_,i) => ({...source, from:'assistant', quote:job.answer.slice(0,i+1)}));
  let calls = 0;
  const result = await run(input => {
    calls++;
    if (input.correction) assert.match(input.correction.error, /evidence.*八条/);
    const evidence = input.correction ? [old] : [old, ...current];
    return output({topics:[change({nodes:[{...card,evidence}],resolves:['h']})]});
  }, graph);
  assert.equal(calls, 2);
  assert.deepEqual(result.topics[0].canvas.nodes[0].evidence, [old]);
  assert.deepEqual(result.clearHolds, ['h']);
});

test('大主题按本轮相关性唤回预览外的旧卡，模型只接收有限候选',async () => {
  const older = {...canvas.nodes[0],id:'older',title:'色温控制',detail:'暖光色温和观众识别有何关系'};
  const unrelated = Array.from({length:10},(_,i) => ({...card,id:'other_'+i,title:'另一项设计'+i,detail:'进场安排'}));
  const large = {...canvas,nodes:[...unrelated,older]};
  const graph = {topics:[{...topic,cards:unrelated.slice(0,6)}]};
  await planRetention(async (_schema,_instructions,input) => {
    assert.equal(input.candidates[0].cards[0].id,older.id);
    assert.ok(input.candidates[0].cards.length <= 6);
    return output({});
  },graph,() => ({revision:3,canvas:large,links:[]}),{...job,prompt:'色温控制用暖光吗？',answer:'看观众识别。'});
});

test('摘要换措辞不产生修订，用户有直接纠正证据时可独立更新摘要',async () => {
  const question = {...job,prompt:'能证明是强退前没写入吗？',answer:'还需要验证写入和读回。'};
  const none = await run(() => output({topics:[change({summary:'仍需验证。',reason:'重申待查边界'})]}),{topics:[topic]},question);
  assert.deepEqual(none.topics,[]);
  const correction = {...job,prompt:'请纠正摘要，现阶段只试用 B。'};
  const changed = await run(() => output({topics:[change({summary:'现阶段试用 B。',reason:correction.prompt})]}),{topics:[topic]},correction);
  assert.equal(changed.topics[0].canvas.summary,'现阶段试用 B。');
});

test('重复的同一修改合并，同 ID 的 remove/add 可原位替换已有边，卡片内容不受影响',async () => {
  const node2 = {...canvas.nodes[0], id:'next'};
  const original = {id:'r', from:'option',to:'next',kind:'备选'};
  const replacement = {...original,kind:'用作对照'};
  const previous = {...canvas,nodes:[...canvas.nodes,node2],relations:[original]};
  let calls = 0;
  const result = await planRetention(async () => {
    calls++;
    return output({topics:[change({removeRelations:['r','r'],addRelations:[replacement,{...replacement}]})]});
  },{topics:[topic]},() => ({revision:3,canvas:previous,links:[]}),job);
  assert.equal(calls,1);
  assert.deepEqual(result.topics[0].canvas.relations,[replacement]);
  assert.deepEqual(result.topics[0].canvas.nodes,previous.nodes);
});

test('可纠正的证据错误触发一次带字段诊断的完整重提；双轮原话通过核验才交给存储', async () => {
  const calls = [];
  const result = await planRetention(async (_schema,_instructions,input) => {
    calls.push(input);
    const evidence = [input.correction ? old : {...old,quote:'编造的依据'}];
    return output({topics:[change({nodes:[{...card,evidence}]})]});
  },{topics:[topic]},() => ({revision:3,canvas,links:[]}),job);
  assert.equal(calls.length,2);
  assert.match(calls[1].correction.error,/nodes\[0\].evidence/);
  assert.ok(!JSON.stringify(calls[1]).includes('编造的依据'));
  assert.deepEqual(result.topics[0].canvas.nodes[0].evidence,[old]);
});

test('不同操作内容冲突只允许一次修正，仍错误或用空批覆盖失败都不能提交',async () => {
  const bad = output({topics:[change({moves:[{id:'option',x:1,y:1},{id:'option',x:2,y:1}]})]});
  for (const corrected of [bad,output({})]) {
    let calls = 0;
    await assert.rejects(planRetention(async () => ++calls === 1 ? bad : corrected,
      {topics:[topic]},() => ({revision:3,canvas,links:[]}),job),/不同内容|清空/);
    assert.equal(calls,2);
  }
});

test('底层模型或存储故障和并发修订冲突均不进入模型纠正',async () => {
  const untouched = new Error('transport-unavailable');
  let calls = 0;
  await assert.rejects(planRetention(async () => { calls++; throw untouched; },
    {topics:[topic]},() => assert.fail(),job), e => e === untouched);
  assert.equal(calls,1);
  for (const read of [() => { throw untouched; }, () => ({revision:4,canvas,links:[]})]) {
    let count = 0;
    await assert.rejects(planRetention(async () => { count++; return output({topics:[change({nodes:[card]})]}); },
      {topics:[topic]},read,job),e => e === untouched || e.code === 'RETENTION_CONFLICT');
    assert.equal(count,1);
  }
});

test('无关候选不凑数，指定主题后连同会话的其他候选与暂候也不发送', async () => {
  const unrelated = {...topic,id:'other',title:'橙色南瓜',summary:'蔬菜',cards:[]};
  const graph = {topics:[topic,unrelated]};
  await run(input => {
    assert.deepEqual(input.candidates.map(t=>t.id),['filter']);
    return output({});
  },graph);
  await run(input=>{
    assert.deepEqual(input.candidates.map(t=>t.id),['other']);
    assert.equal(input.topicScope,'橙色南瓜');
    assert.deepEqual(input.holds,[]);
    return output({});
  },{...graph,holds:[{evidence:[old]}]},{...job,prompt:'仅限主题「橙色南瓜」继续。'});
});

test('同一方向已有概览边时，改写含义须在发布前修正，仍能保存本轮有效卡片', async () => {
  const target = {...topic,id:'target',title:'第二种',cards:[]};
  const links = [{to:target.id,kind:'依赖'}];
  const patch = change({nodes:[card]});
  const link = {from:topic.id,to:target.id,kind:'替代',quote:job.prompt};
  const calls = [];
  const batch = await planRetention(async (_, __, input) => {
    calls.push(input);
    return output({topics:[patch],overviewLinks:input.correction ? [] : [link]});
  },{topics:[{...topic,links},target]},()=>({revision:3,canvas,links}),job);
  assert.equal(calls.length,2);
  assert.match(calls[1].correction.error,/概览关联/);
  assert.deepEqual(batch.overviewLinks,[]);
  assert.deepEqual(batch.topics[0].links,links);
  assert.equal(batch.topics[0].canvas.nodes[0].confirmation,'confirmed');
});
