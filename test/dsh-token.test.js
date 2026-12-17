import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Load only workspace source with an isolated diagnostic directory. Never load
// DSH, install a profile, start the real connector, or call a model in this test.
const folder = mkdtempSync(join(tmpdir(), 'idealoom-dsh-token-'));
const previousPrivateDir = process.env.IDEALOOM_PRIVATE_DIR;
process.env.IDEALOOM_PRIVATE_DIR = folder;
const { normalizeNativeUsage, createNativeUsageCollector, apply } = await import('../integrations/dsh-native/index.js');
if (previousPrivateDir === undefined) delete process.env.IDEALOOM_PRIVATE_DIR;
else process.env.IDEALOOM_PRIVATE_DIR = previousPrivateDir;
after(() => {
  assert.ok(folder.startsWith(join(tmpdir(), 'idealoom-dsh-token-')));
  rmSync(folder, { recursive: true, force: true });
});

const start = attemptId => ({ type: 'start', attemptId, revision: 1, turn: 1, step: 1 });
const chunk = (attemptId, index, usage) => ({ type: 'chunk', attemptId, index, revision: index + 2,
  time: 1, chunk: { type: 'usage', usage } });
const end = attemptId => ({ type: 'end', attemptId, index: 3, revision: 5,
  outcome: { kind: 'committed', eventType: 'assistant/attempt', seq: 1 } });

test('normalizes authoritative DSH disjoint cache counters, not text or reasoning estimates', () => {
  assert.deepEqual(normalizeNativeUsage({ inputTokens: 20, outputTokens: 7, cacheReadTokens: 10,
    cacheWriteTokens: 4, totalTokens: 41, reasoningTokens: 6 }),
  { inputTokens: 34, outputTokens: 7, cachedInputTokens: 10, totalTokens: 41 });
  assert.deepEqual(normalizeNativeUsage({ inputTokens: 0, outputTokens: 0 }),
    { inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  assert.deepEqual(normalizeNativeUsage({ inputTokens: 2, outputTokens: 3, cacheReadTokens: 0 }),
    { inputTokens: 2, outputTokens: 3, cachedInputTokens: 0, totalTokens: 5 });
  for (const value of [null, {}, { outputTokens: 1 }, { inputTokens: 1 },
    { inputTokens: -1, outputTokens: 0 }, { inputTokens: '2', outputTokens: 1 },
    { inputTokens: 0.5, outputTokens: 0 }, { inputTokens: NaN, outputTokens: 0 },
    { inputTokens: Infinity, outputTokens: 0 }, { inputTokens: 1, outputTokens: 1, totalTokens: 1 },
    { inputTokens: 1, outputTokens: 0, cacheReadTokens: -1 },
    { inputTokens: 1, outputTokens: 0, cacheWriteTokens: '1' },
    { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
    { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0, cacheReadTokens: 1 }]) {
    assert.equal(normalizeNativeUsage(value), null, JSON.stringify(value));
  }
});

test('one ledger entry per native attempt, retries and missing/cancelled/abandoned usage included', async () => {
  const collector = createNativeUsageCollector();
  const records = [];
  collector.onFrame(chunk('not-observed-start', 0, { inputTokens: 999, outputTokens: 999 }));
  for (const id of ['own-session:1', 'own-session:2', 'own-session:3', 'own-session:4']) {
    collector.onFrame(start(id));
    collector.onFrame(start(id));
  }
  collector.onFrame(chunk('own-session:1', 0, { inputTokens: 10, outputTokens: 1 }));
  collector.onFrame(chunk('own-session:1', 1, { inputTokens: 10, outputTokens: 2 }));
  collector.onFrame(chunk('own-session:1', 0, { inputTokens: 1000, outputTokens: 1000 }));
  collector.onFrame(end('own-session:1')); // failed attempt with usage still counts
  collector.onFrame(chunk('own-session:1', 2, { inputTokens: 1000, outputTokens: 1000 }));
  collector.onFrame(end('own-session:1'));
  collector.onFrame(chunk('own-session:2', 0, { inputTokens: 8, outputTokens: 3, cacheReadTokens: 2 }));
  collector.onFrame({ ...end('own-session:2'), outcome: { kind: 'abandoned' } });
  collector.onFrame(end('own-session:3')); // no usage: missing, never synthetic zero
  collector.onFrame(chunk('own-session:4', 0, { inputTokens: 4 })); // incomplete before disposal
  await collector.flush(async record => { records.push(record); });
  await collector.flush(async () => { assert.fail('flush must be idempotent'); });
  assert.equal(records.length, 4);
  assert.equal(new Set(records.map(record => record.requestId)).size, 4);
  assert.ok(records.every(record => /^dsh_[a-f0-9]{32}$/.test(record.requestId)));
  assert.deepEqual(records.map(record => record.usage), [
    { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
    { inputTokens: 10, outputTokens: 3, cachedInputTokens: 2, totalTokens: 13 }, null, null,
  ]);
  const again = createNativeUsageCollector();
  again.onFrame(start('own-session:1'));
  await again.flush(record => { assert.equal(record.requestId, records[0].requestId); });
});

test('recording errors are isolated and do not prevent accounting later attempts', async () => {
  const collector = createNativeUsageCollector();
  collector.onFrame(start('own:1'));
  collector.onFrame(start('own:2'));
  let calls = 0;
  await collector.flush(async () => { calls++; throw new Error('storage unavailable'); });
  assert.equal(calls, 2);
});

async function runAdapter(t, { success = false, usageFailure = false, idleFailure = false, disposalUsage = false, publishConflict = false } = {}) {
  const calls = [];
  const events = new Map();
  let cleanup;
  let resolveDone;
  const done = new Promise(resolve => { resolveDone = resolve; });
  const spawnMock = t.mock.method(childProcess, 'spawn', (_executable, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = { resume() {} };
    child.stdin = new EventEmitter();
    child.stdin.end = input => {
      const action = args[1];
      calls.push({ action, args, payload: input === undefined ? undefined : JSON.parse(input) });
      queueMicrotask(() => {
        const reply = ['read', 'context'].includes(action)
          ? { snapshot: { status: calls.some(call => call.action === 'publish') ? 'connected' : 'configured',
            saveMode: 'automatic', updatedAt: 'unchanged-generation', id: 'connection' }, topics: [] }
          : action === 'publish' ? { topics: [], viewerUrl: 'http://test.invalid' } : { ok: true };
        child.stdout.emit('data', Buffer.from(JSON.stringify(reply)));
        const firstConflict = action === 'publish' && publishConflict && calls.filter(c => c.action === 'publish').length === 1;
        child.emit('close', firstConflict ? 75 : action === 'usage' && usageFailure ? 1 : 0);
        if (success && !firstConflict && action === 'publish') resolveDone();
        if (!success && action === 'usage' && calls.filter(c => c.action === 'usage').length === (idleFailure ? 1 : 2)) resolveDone();
      });
    };
    child.kill = () => {};
    return child;
  });
  syncBuiltinESMExports();
  const on = (map, name, callback) => {
    map.set(name, callback);
    return () => map.delete(name);
  };
  let attempt = 0;
  const attemptId = () => 'plugin-created-session:' + attempt;
  const agent = { id: 'plugin-created-session', cancel() {},
    followup() {
      attempt++;
      const feed = frame => scoped.get('agent/assistant-stream')({ agent, frame });
      // Even a mistakenly delivered parent frame is rejected by object identity.
      scoped.get('agent/assistant-stream')({ agent: { id: 'parent' }, frame: start('parent:1') });
      feed(start(attemptId()));
      feed(chunk(attemptId(), 0, { inputTokens: 5, outputTokens: 2, cacheReadTokens: 3 }));
      if (!disposalUsage) feed(end(attemptId()));
      scoped.get('session/event')({ id: agent.id }, { type: 'assistant/message', data: {
        message: { content: [{ type: 'text', text: success ? '{"topics":[],"holds":[],"clearHolds":[],"overviewLinks":[]}' : 'not JSON' }] },
      } });
      scoped.get('session/event')({ id: agent.id }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
    },
    async whenIdle() { if (idleFailure) throw new Error('native cancellation/failure'); },
  };
  const scoped = new Map();
  const ctx = { on: (name, callback) => on(events, name, callback),
    effect(callback) { cleanup = callback(); },
    agents: { get() { return { model: { current: () => ({ provider: 'fixture', model: 'fixture' }) } }; },
      async create(options) {
        assert.equal(options.meta.origin, 'subagent');
        options.setup({ tools: { restrict() {}, guard() {} }, on: (name, callback) => on(scoped, name, callback) }, agent);
        return { agent, async dispose() {
          if (disposalUsage) {
            scoped.get('agent/assistant-stream')({ agent,
              frame: chunk(attemptId(), 1, { inputTokens: 5, outputTokens: 4, cacheReadTokens: 3 }) });
            scoped.get('agent/assistant-stream')({ agent, frame: end(attemptId()) });
          }
        } };
      },
    },
  };
  try {
    apply(ctx);
    const session = { id: 'parent', header: { origin: 'user' } };
    const emit = (type, data) => events.get('session/event')(session, { type, data });
    emit('turn/start', { turn: 1 });
    emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep this useful design decision.' }] });
    emit('assistant/message', { turn: 1, usage: { inputTokens: 999, outputTokens: 999 },
      message: { content: [{ type: 'text', text: 'A durable design explanation.' }] } });
    emit('turn/end', { turn: 1, reason: { kind: 'completed' } });
    await done;
    await cleanup();
    return calls;
  } finally {
    spawnMock.mock.restore();
    syncBuiltinESMExports();
  }
}

test('adapter records failed JSON extraction independently of publish, excludes parent usage', async t => {
  const calls = await runAdapter(t);
  assert.deepEqual(calls.map(call => call.action), ['context', 'usage', 'usage']);
  assert.equal(calls[1].args[3], '-');
  assert.notEqual(calls[1].payload.requestId,calls[2].payload.requestId);
  assert.deepEqual(calls[1].payload.usage, { inputTokens: 8, outputTokens: 2, cachedInputTokens: 3, totalTokens: 10 });
});

test('adapter retains listener through failed/cancelled disposal settlement', async t => {
  const calls = await runAdapter(t, { idleFailure: true, disposalUsage: true });
  assert.deepEqual(calls.map(call => call.action), ['context', 'usage']);
  assert.deepEqual(calls[1].payload.usage, { inputTokens: 8, outputTokens: 4, cachedInputTokens: 3, totalTokens: 12 });
});

test('usage CLI failure does not stop a valid extraction from reaching publish', async t => {
  const calls = await runAdapter(t, { success: true, usageFailure: true });
  assert.deepEqual(calls.map(call => call.action), ['context', 'usage', 'read', 'publish', 'read']);
});

test('adapter reloads session context once on revision conflict and retains native usage for both attempts', async t => {
  const calls = await runAdapter(t,{success:true,publishConflict:true});
  assert.deepEqual(calls.map(call => call.action),['context','usage','read','publish','context','usage','read','publish','read']);
});
