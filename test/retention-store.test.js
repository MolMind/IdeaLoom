import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openCaptureStore } from '../src/viewer-capture-store.js';

const connection = 'a'.repeat(24);
const other = 'b'.repeat(24);
const foreign = 'c'.repeat(24);
const source = (turn, quote, session = 'chat') => ({ session, turn, from: 'user', quote });
const initial = id => ({ id, harness: 'native', scope: 'harness', format: 'idealoom-canvas', version: 1, revision: 0, canvas: null, project: '讨论' });
const canvas = (title, origin = source('one', '两个方案')) => ({
  title, summary: title, nodes: [{ id: 'card', title, type: '方案', detail: title, confirmation: 'suggested',
    source: origin, position: {x: 0, y: 0} }], relations: []
});
const asNew = canvas => ({ id: null, baseRevision: 0, canvas, links: [] });
const hold = (id, clue = '选择第二个', gap = '要区分两组选项') => ({
  id, clue, gap, cues: ['第二个'], topicIds: [], evidence: [source('one', '第二个先试')]
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'loom-retention-'));
  const dir = join(root, 'view'), dbFile = join(root, 'capture.sqlite');
  const store = openCaptureStore(dbFile), db = new DatabaseSync(dbFile);
  t.after(() => {store.close(); db.close(); rmSync(root, {recursive:true, force:true});});
  store.attach(initial(connection), dir);
  store.attach(initial(other), dir);
  store.attach(initial(foreign), join(root, 'other'));
  const context = (id = connection, session = 'chat') => store.graph(id, undefined, session);
  const publish = (turn, topics, opts = {}) => store.publishGraph(connection, topics, undefined, {session: 'chat', turn, ...opts});
  return {dir, store, db, context, publish};
}

test('暂候按宿主与会话隔离；冲突、伪造跨轮证据和发布失败回滚；事件重放不重复建卡', t => {
  const {dir, store, context, publish} = fixture(t);
  const first = hold('choice'), second = hold('color', '颜色更暖', '对象未知');
  publish('one', [], {holds:[first, second]});
  assert.deepEqual(context(other).holds, []);
  assert.deepEqual(context(connection, 'other-chat').holds, []);
  assert.deepEqual(store.graph(connection).holds, undefined);
  const revision = context().holdRevision;
  publish('discard', [], {clearHolds:['color'], holdRevision:revision});
  const selected = canvas('先试 B', source('two','我指同时看问答'));
  selected.nodes[0].confirmation = 'confirmed';
  selected.nodes[0].evidence = [first.evidence[0]];
  assert.throws(() => publish('two',[asNew(selected)],{clearHolds:['choice'],holdRevision:revision}),/暂候已更新/);
  const options = {clearHolds:['choice'],holdRevision:context().holdRevision};
  const forged = structuredClone(selected);
  forged.nodes[0].evidence[0].quote = '未说过';
  assert.throws(() => publish('two',[asNew(forged)],options),/跨轮证据/);
  const badLink = {from:'d'.repeat(24), to:'e'.repeat(24), kind:'用于检验'};
  assert.throws(() => publish('two',[asNew(selected)],{...options,overviewLinks:[badLink]}),/概览关联/);
  assert.deepEqual(context().holds, [first]);
  assert.equal(context().topics.length, 0);
  const result = publish('two',[asNew(selected)],options);
  assert.equal(context().holds.length, 0);
  assert.deepEqual(result.topics[0].canvas.nodes[0].evidence, first.evidence);
  assert.equal(result.topics[0].revision, 1);
  assert.deepEqual(publish('two',[asNew(selected)],options).topics, result.topics);
  assert.equal(context().topics.length, 1);
  store.flush(dir);
});

test('读取、重复提及或原样写回不会续期，实质补充才延长七天，断开后清除', t => {
  const {store, db, context, publish} = fixture(t);
  const first = hold('choice');
  publish('one', [], {holds:[first]});
  const expires = () => db.prepare('SELECT expires FROM retention_holds').get()?.expires;
  const oldExpiry = Date.now() + 60000;
  db.prepare('UPDATE retention_holds SET expires=?').run(oldExpiry);
  publish('repeat',[],{holds:[{...first,evidence:[...first.evidence, source('repeat','第二个先试')]}]});
  context();
  assert.equal(expires(),oldExpiry);
  const updated = {...first,gap:'已定位展览，晚场还是早场？',evidence:[...first.evidence,source('clarify','展览那一组')]};
  publish('clarify',[],{holds:[updated]});
  assert.ok(expires() > oldExpiry + 6 * 86400000);
  db.prepare('UPDATE retention_holds SET expires = 0').run();
  assert.deepEqual(context().holds,[]);
  assert.equal(expires(),undefined);
  publish('restated',[],{holds:[{...first,evidence:[source('restated','又有两组选项')]}]});
  store.detach(connection);
  assert.equal(expires(),undefined);
});

test('归档允许跨连接新增概览边，禁止替换正文、改布局、删除或改写已有冻结关联，旧 writer 同样受保护', t => {
  const {dir, store, db, publish} = fixture(t);
  const [a,b,c] = publish('one',['甲','乙','丙'].map(title => asNew(canvas(title)))).topics;
  const archive = topic => store.editTopic(topic.id,dir,topic.revision,'archive');
  archive(a); archive(b);
  const foreignTopic = store.publishGraph(foreign,[asNew(canvas('图外'))]).topics[0];
  const link = {from:a.id,to:b.id,kind:'约束'};
  const overlay = list => store.publishGraph(other,[],undefined,{overviewLinks:list});
  const frozen = overlay([link]).topics[0];
  assert.deepEqual(frozen.canvas,a.canvas);
  assert.equal(frozen.canvasUpdatedAt,a.canvasUpdatedAt);
  assert.equal(frozen.archived,true);
  assert.equal(overlay([link]).topics[0].revision,frozen.revision);
  assert.throws(() => overlay([{...link,kind:'替换旧关系'}]),/不能替换/);
  assert.throws(() => overlay([{...link,to:foreignTopic.id}]),/同一图谱/);
  assert.throws(() => overlay([{...link,from:c.id}]),/可写主题/);
  const changed = structuredClone(frozen);
  changed.canvas.nodes[0].position.x = 425;
  assert.throws(() => store.publishGraph(connection,[{id:a.id,baseRevision:frozen.revision,canvas:changed.canvas}]),/归档/);
  const oldWrite = snapshot => db.prepare('UPDATE projects SET snapshot=? WHERE id=?').run(JSON.stringify(snapshot),snapshot.id);
  assert.throws(() => oldWrite(changed),/归档/);
  const legacy = {...frozen,revision:frozen.revision+1};
  delete legacy.archived;
  assert.throws(() => oldWrite(legacy),/归档/);
  assert.throws(() => oldWrite({...frozen,links:[]}),/概览关联/);
  const active = store.publishGraph(connection,[{id:c.id,baseRevision:c.revision,canvas:c.canvas,links:[{to:b.id,kind:'依赖'}]}]).topics[0];
  assert.throws(() => store.publishGraph(connection,[{id:c.id,baseRevision:active.revision,canvas:c.canvas,links:[]}]),/概览关联/);
  assert.throws(() => oldWrite({...active,links:[]}),/概览关联/);
  store.removeTopic(b.id,dir,b.revision+1);
  assert.deepEqual(store.graph(connection,a.id).snapshot.links,[]);
  assert.deepEqual(store.graph(connection,c.id).snapshot.links,[]);
});

test('独立 SQLite 连接上的过期规划不会消费已被另一轮补充的暂候', t => {
  const {store, db, context, publish} = fixture(t);
  const peer = openCaptureStore(db.location());
  t.after(() => peer.close());
  publish('one', [], {holds:[hold('choice')]});
  const before = peer.graph(connection,undefined,'chat');
  publish('new-detail',[], {holdRevision:before.holdRevision, holds:[{
    ...hold('choice'),gap:'已经定位到展览，尚未确定早晚场',
    evidence:[source('one','第二个先试'),source('new-detail','展览那组')]
  }]});
  assert.throws(() => peer.publishGraph(connection,[asNew(canvas('过时决定'))],undefined,
    {session:'chat',turn:'outdated',clearHolds:['choice'],holdRevision:before.holdRevision}), /暂候已更新/);
  assert.deepEqual(context().topics,[]);
  assert.equal(context().holds[0].gap,'已经定位到展览，尚未确定早晚场');
  assert.equal(store.graph(other).snapshot.revision,0);
});

test('旧工作区归档后，legacy 外部发布与已排队的完成事件都不能碰既有画布；概览仍能新增连线', t => {
  const {dir, store} = fixture(t);
  const legacy = { ...initial('d'.repeat(24)) };
  delete legacy.scope;
  store.external('attach',legacy,dir);
  store.external('publish',legacy,dir,{baseRevision:0,canvas:canvas('旧主题')});
  store.remember(legacy.id,'chat','queued','正在修改');
  store.ready(legacy.id,'chat','queued','即将提交','');
  store.claim(legacy.id,'writer');
  const frozen = store.editTopic(legacy.id,dir,1,'archive');
  assert.throws(() => store.external('publish',legacy,dir,{baseRevision:frozen.revision,canvas:canvas('覆盖')}),/归档/);
  store.finish(legacy.id,'writer',canvas('覆盖布局'));
  assert.deepEqual(store.graph(legacy.id).snapshot.canvas,frozen.canvas);
  const topic = store.publishGraph(connection,[asNew(canvas('新主题'))]).topics[0];
  const result = store.publishGraph(connection,[],undefined,{overviewLinks:[{from:legacy.id,to:topic.id,kind:'提供依据'}]});
  assert.deepEqual(result.topics[0].canvas,frozen.canvas);
  assert.deepEqual(result.topics[0].links,[{to:topic.id,kind:'提供依据'}]);
});
