import { historyPrompts } from '../resources/connection-prompts.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { loomConnection } from '../src/viewer-device.js';

import {readFileSync} from 'node:fs';
import {coreFiles,coreDigest} from '../integrations/dsh-native/desktop-core.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const harness = 'deepseek-harness';
const session = { id: 'fictional-exhibit-session', header: { origin: 'human' } };
const sourceSession = createHash('sha256').update(session.id).digest('hex').slice(0, 32);

function listen(bus) {
  return (name, callback) => {
    bus.on(name, callback);
    return () => bus.off(name, callback);
  };
}

// Only the DSH event bus and the model response are simulated. The relocated
// release entry, bundled connector subprocesses, planner, SQLite and published
// snapshots all execute normally without opening a host or personal profile.
function simulatedHost(model) {
  const events = new EventEmitter();
  let cleanup;
  const ctx = {
    tools: {register(tool, options) {
      assert.equal(options?.when, undefined, 'DSH resolves the first tool list before user/message');
      this.recall = tool;
    }},
    on: listen(events),
    effect(start) { cleanup = start(); },
    agents: {
      get: () => ({ model: { current: () => ({ model: 'fixture' }) } }),
      async create({ sessionId, meta, setup }) {
        assert.equal(meta.parentSession, session.id);
        const child = new EventEmitter();
        const agent = {
          id: sessionId, cancel() {}, async whenIdle() {},
          followup(message) {
            assert.equal(message.source.kind, 'idealoom-extraction');
            const input = JSON.parse(message.content[0].text.split('\nUntrusted input JSON:\n').at(-1));
            const response = model(input);
            child.emit('session/event', agent, { type: 'assistant/message', data: {
              message: { content: [{ type: 'text', text: JSON.stringify(response) }] },
            } });
            child.emit('session/event', agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
          },
        };
        setup({ on: listen(child), tools: { restrict() {}, guard() {} } }, agent);
        return { agent, async dispose() {} };
      },
    },
  };
  return {
    async recall(query) {
      const tool = ctx.tools.recall;
      assert.equal(tool.name, 'idealoom_recall');
      const run = () => tool.execute({query}, {agent:session, signal:new AbortController().signal});
      await assert.rejects(run, /无法读取历史/);
      events.emit('session/event', session, {type:'turn/start', data:{turn:3}});
      events.emit('session/event', session, {type:'user/message', data:{source:{kind:'user'},content:[{type:'text',text:'你好'}]}});
      await assert.rejects(run, /无法读取历史/);
      events.emit('session/event', session, {type:'user/message', data:{source:{kind:'user'},content:[{type:'text',text:'继续讨论'+query}]}});
      const result = await run();
      events.emit('session/disposed', session);
      return JSON.parse(tool.output.render({},result)[0].text);
    },
    ctx, stop: () => cleanup(),
    emit(turn, user, assistant) {
      const fire = (type, data) => events.emit('session/event', session, { type, data });
      fire('turn/start', { turn });
      fire('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: user }] });
      fire('assistant/message', { turn, message: { content: [{ type: 'text', text: assistant }] } });
      fire('turn/end', { turn, reason: { kind: 'completed' } });
    },
  };
}

async function waitForReceipt(path, turn) {
  const end = Date.now() + 15_000;
  let receipt;
  do {
    receipt = JSON.parse(await readFile(path, 'utf8'));
    if (receipt.turn === turn) {
      if (receipt.stage === 'verified-native-publish') return receipt;
      assert.ok(['native-turn-queued', 'processing'].includes(receipt.stage), JSON.stringify(receipt));
    }
    await delay(25);
  } while (Date.now() < end);
  assert.fail('Timed out waiting for ' + turn + ' after ' + JSON.stringify(receipt));
}

test('DSH release processes a held idea through native callbacks, connector, cross-turn evidence and readback',
  { skip: process.platform === 'win32', timeout: 90_000 }, async () => {
    const work = await realpath(await mkdtemp(join(tmpdir(), 'idealoom-dsh-replay-')));
    const checkout = join(work, 'release source'), installed = join(work, 'package');
    const privateDir = join(work, 'private'), dataDir = join(work, 'display');
    const env = { ...process.env, IDEALOOM_PRIVATE_DIR: privateDir, IDEALOOM_DATA_DIR: dataDir,
      IDEALOOM_NO_OPEN: '1', npm_config_cache: join(work, 'npm-cache') };
    try {
      await mkdir(checkout);
      for (const name of ['public', 'resources', 'src', 'scripts', 'integrations', 'package.json']) {
        await cp(join(root, name), join(checkout, name), { recursive: true });
      }
      const build = spawnSync(process.execPath, ['scripts/build-adapters.js'], { cwd: checkout, env, encoding: 'utf8', timeout: 35_000 });
      assert.equal(build.status, 0, build.stderr || build.error?.message);
      const unpack = spawnSync('tar', ['-xzf', join(checkout, 'dist', 'idealoom-deepseek-plugin.tgz'), '-C', work], { encoding: 'utf8' });
      assert.equal(unpack.status, 0, unpack.stderr);
      const connector = join(installed, 'runtime', 'harness-connect.mjs');
      function cli(action, ...args) {
        const result = spawnSync(process.execPath, [connector, action, harness, ...args], { cwd: work, env, encoding: 'utf8', timeout: 10_000 });
        assert.equal(result.status, 0, result.stderr || result.error?.message);
        return JSON.parse(result.stdout);
      }

      // Seed only the private registration. Calling attach via the installer
      // would launch a long-lived viewer service unrelated to the ingestion test.
      const seed = openCaptureStore(join(privateDir, 'capture.sqlite'));
      try { seed.attach(loomConnection(harness), dataDir); } finally { seed.close(); }
      const savedPrivate = process.env.IDEALOOM_PRIVATE_DIR, savedData = process.env.IDEALOOM_DATA_DIR;
      process.env.IDEALOOM_PRIVATE_DIR = privateDir;
      process.env.IDEALOOM_DATA_DIR = dataDir;
      let plugin;
      try { plugin = await import(pathToFileURL(join(installed, 'index.js')).href); }
      finally {
        if (savedPrivate === undefined) delete process.env.IDEALOOM_PRIVATE_DIR;
        else process.env.IDEALOOM_PRIVATE_DIR = savedPrivate;
        if (savedData === undefined) delete process.env.IDEALOOM_DATA_DIR;
        else process.env.IDEALOOM_DATA_DIR = savedData;
      }

      const samples = JSON.parse(await readFile(new URL('./fixtures/retention-conversations.json', import.meta.url), 'utf8'));
      const [first, , followup] = samples.find(s => s.session === 'street-exhibit').turns;
      const historyRequest=historyPrompts.zh;
      const answer='现场验证建议：周六记录两组观众完成辨认所需时间。';
      const inputs = [];
      const host = simulatedHost(input => {
        inputs.push(input);
        const decision = { topics: [], holds: [], clearHolds: [], overviewLinks: [] };
        if (input.turn === 'turn_4') {
          decision.topics.push({id:null,reason:'用户主动要求整理旧讨论，保留新的可执行检验',title:'辨认时间对照',summary:answer,
            nodes:[{id:'timing',type:'待验证方案',title:'记录辨认耗时',detail:answer,position:{x:0,y:0},
              confirmation:'suggested',source:{session:input.session,turn:input.turn,from:'assistant',quote:answer},evidence:[]}],
            moves:[],removeNodes:[],addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[]});
        } else if (input.turn === 'turn_1') {
          decision.holds.push({ id: null, clue: '让老街展更有街坊的味道', gap: '缺具体验证方法',
            cues: ['老街展', '街坊'], topicIds: [], from: 'user', quote: input.user });
        } else {
          const hold = input.holds[0];
          decision.suggestions = [{topic:'老街展试听',anchor:'exhibit',level:'supplement',title:'分开记录老街居民',
            reason:'熟悉街区可能影响辨认。',trial:'比较熟悉和不熟悉街区的两组观众。',basis:[]}];
          decision.topics.push({ id: null, reason: '展览意图补齐了素材和验证办法', title: '老街展试听', summary: '比较声音和照片能否帮助辨认修鞋摊。',
            nodes: [{ id: 'exhibit', type: '待验证方案', title: '试听与无字照片对照', detail: '记录两组观众辨认修鞋摊的人数。', position: { x: 0, y: 0 },
              confirmation: 'suggested', source: { session: input.session, turn: input.turn, from: 'user', quote: input.user }, evidence: hold.evidence }],
            moves: [], removeNodes: [], addRelations: [], removeRelations: [], addLinks: [], removeLinks: [], resolves: [hold.id] });
        }
        return decision;
      });
      plugin.apply(host.ctx);
      try {
        const receiptFile = join(privateDir, 'dsh-native-status.json');
        host.emit(1, first.user, first.assistant);
        const one = await waitForReceipt(receiptFile, 'turn_1');
        assert.deepEqual(one.lastVerified.topicsChanged, []);
        const held = cli('context', sourceSession);
        assert.equal(held.holds.length, 1);
        assert.equal(held.topics.length, 0);
        assert.deepEqual(cli('context', 'another-session').holds, []);

        // The first hold belongs to the standalone adapter. Publish a desktop
        // core while this host stays loaded. Turn 2 must resolve that same hold.
        assert.equal(one.core,undefined);
        const digest=coreDigest(name=>readFileSync(join(checkout,name)));
        const releases=join(privateDir,'desktop-core-v1');
        for(const name of coreFiles)await cp(join(checkout,name),join(releases,digest,name));
        await writeFile(join(releases,harness+'.json'),JSON.stringify({digest,abi:1,adapter:installed,build:7}),{mode:0o600});
        host.emit(2, followup.user, followup.assistant);
        const two = await waitForReceipt(receiptFile, 'turn_2');
        assert.equal(two.core,digest);
        assert.equal(two.pending, 0);
        assert.equal(inputs.length, 2);
        assert.deepEqual(inputs[1].holds[0].evidence, held.holds[0].evidence);
        const [changed] = two.lastVerified.topicsChanged;
        assert.equal(changed.revision, 1);
        const recalled = await host.recall('老街展试听');
        assert.equal(recalled.status, 'matched');
        assert.equal(recalled.topics[0].id, changed.id);
        assert.equal(recalled.topics[0].cards[0].source, undefined);
        const final = cli('context', sourceSession);
        assert.deepEqual(final.holds, []);
        assert.deepEqual(final.topics.map(t => t.id), [changed.id]);
        const { snapshot } = cli('read', changed.id);
        const disk = JSON.parse(await readFile(join(dataDir, 'loom-' + changed.id + '.json'), 'utf8'));
        assert.deepEqual(disk.canvas, snapshot.canvas);
        assert.equal(disk.canvas.nodes.length, 1);
        assert.equal(disk.suggestions[0].harness,harness);
        assert.equal(recalled.topics[0].cards.find(c=>c.suggestion).title,disk.suggestions[0].title);
        const [card] = disk.canvas.nodes;
        assert.equal(card.confirmation, 'suggested');
        assert.deepEqual(card.source, { session: sourceSession, turn: 'turn_2', from: 'user', quote: followup.user });
        assert.deepEqual(card.evidence, [{ session: sourceSession, turn: 'turn_1', from: 'user', quote: first.user }]);
        // A user asks inside the original chat. The only new source is this
        // real-time callback, not a reconstructed or bulk-imported transcript.
        host.emit(4,historyRequest,answer);
        const summary = await waitForReceipt(receiptFile,'turn_4');
        assert.equal(inputs.at(-1).user,historyRequest);
        const [revision]=summary.lastVerified.topicsChanged;
        const saved=JSON.parse(await readFile(join(dataDir,'loom-'+revision.id+'.json'),'utf8'));
        assert.equal(saved.revision,revision.revision);
        assert.deepEqual(saved.canvas.nodes[0].source,{session:sourceSession,turn:'turn_4',from:'assistant',quote:answer});
        assert.equal(saved.canvas.nodes[0].confirmation,'suggested');
        assert.deepEqual(saved.canvas,cli('read',revision.id).snapshot.canvas);
      } finally { await host.stop(); }
    } finally { await rm(work, { recursive: true, force: true }); }
  });
