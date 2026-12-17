import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openCaptureStore } from '../src/viewer-capture-store.js';
import { startViewer } from '../src/loom-viewer-server.js';
import { normalizeRequestUsage, validateSnapshot, validateTokenUsage } from '../public/snapshot.js';

const initial = (id = 'a'.repeat(24), harness = 'test-harness') => ({
  format: 'idealoom-canvas', version: 1, scope: 'harness', id, project: harness, harness,
  device: { id: 'fixture-device', name: 'Fixture device' }, status: 'configured', revision: 0, canvas: null,
});
const known = (requestId, inputTokens = 100, outputTokens = 20, cachedInputTokens = 40) => ({
  requestId, usage: { inputTokens, outputTokens, cachedInputTokens },
});
function fixture(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'idealoom-token-')));
  const store = openCaptureStore(join(folder, 'private/capture.sqlite'));
  const directory = join(folder, 'data');
  t.after(() => {
    store.close();
    assert.equal(realpathSync(dirname(folder)), realpathSync(tmpdir()));
    assert.match(folder, /idealoom-token-[^/]+$/);
    rmSync(folder, { recursive: true, force: true });
  });
  const connection = initial();
  store.attach(connection, directory);
  store.flush();
  return { folder, store, directory, connection, graph: () => store.graph(connection.id).snapshot };
}

test('native usage normalization never estimates, adds cache twice, or accepts invalid counters', () => {
  assert.deepEqual(normalizeRequestUsage({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 90 }),
    { inputTokens: 100, outputTokens: 10, cachedInputTokens: 90, totalTokens: 110 });
  assert.equal(normalizeRequestUsage(null), null);
  for (const usage of [{ inputTokens: 2 }, { inputTokens: '2', outputTokens: 1 },
    { inputTokens: -1, outputTokens: 1 }, { inputTokens: 0.5, outputTokens: 1 },
    { inputTokens: 1, outputTokens: 2, cachedInputTokens: 2 },
    { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1 },
    { inputTokens: 1, outputTokens: 2, totalTokens: 4 }]) assert.equal(normalizeRequestUsage(usage), null);
  assert.deepEqual(normalizeRequestUsage({ inputTokens: 0, outputTokens: 0 }),
    { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 });
});

test('ledger is persistent and idempotent; incomplete events can upgrade without changing capture state', t => {
  const { store, folder, connection, graph } = fixture(t);
  const before = graph();
  store.recordUsage(connection.id, { requestId: 'attempt-1', usage: null });
  assert.equal(graph().tokenUsage.unknownRequests, 1);
  assert.equal(graph().tokenUsage.requests, 0);
  store.recordUsage(connection.id, known('attempt-1'));
  const aggregate = graph().tokenUsage;
  assert.equal(aggregate.totalTokens, 120);
  assert.equal(aggregate.requests, 1);
  assert.equal(aggregate.unknownRequests, 0);
  assert.equal(graph().status, 'configured');
  assert.equal(graph().revision, 0);
  assert.equal(graph().updatedAt, before.updatedAt, 'usage is not a new connection generation');
  assert.equal(store.recordUsage(connection.id, known('attempt-1')).recorded, false);
  assert.equal(store.recordUsage(connection.id, { requestId: 'attempt-1', usage: null }).recorded, false);
  assert.throws(() => store.recordUsage(connection.id, known('attempt-1', 101)), /不一致/);
  assert.equal(graph().tokenUsage.totalTokens, 120);
  store.recordUsage(connection.id, known('attempt-2', 20, 5, 0));
  store.recordUsage(connection.id, { requestId: 'attempt-3', usage: null });
  store.flush();
  const restarted = openCaptureStore(join(folder, 'private/capture.sqlite'));
  try {
    const saved = restarted.graph(connection.id).snapshot.tokenUsage;
    assert.equal(saved.totalTokens, 145);
    assert.equal(saved.requests, 2);
    assert.equal(saved.unknownRequests, 1);
    assert.equal(saved.cachedInputTokens, 40);
    assert.equal(saved.since, aggregate.since);
  } finally { restarted.close(); }
  assert.equal(readFileSync(join(folder, 'data', `loom-${connection.id}.json`), 'utf8').includes('attempt-1'), false, 'do not publish native request identifiers');
});

test('billing failures never verify/revive captures; removal/reattach retain already-spent usage', t => {
  const { store, directory, connection, graph } = fixture(t);
  store.recordUsage(connection.id, known('first'));
  store.removeConnection(connection.id, directory);
  store.recordUsage(connection.id, known('in-flight-after-removal', 30, 2, 0));
  assert.equal(graph().removed, true);
  assert.equal(graph().status, 'disconnected');
  assert.equal(graph().tokenUsage.totalTokens, 152);
  store.attach(connection, directory, true);
  assert.equal(graph().status, 'configured');
  assert.notEqual(graph().removed, true);
  assert.equal(graph().tokenUsage.totalTokens, 152);
  assert.equal(store.recordUsage(connection.id, known('first')).recorded, false);
});

test('usage is isolated by connection, never inherited by topics and rejects malformed/overflow events', t => {
  const { store, directory, connection, graph } = fixture(t);
  store.recordUsage(connection.id, known('same-request-id'));
  const other = initial('b'.repeat(24), 'other-harness');
  store.attach(other, directory);
  store.recordUsage(other.id, known('same-request-id', 20, 10, 0));
  assert.equal(graph().tokenUsage.totalTokens, 120);
  assert.equal(store.graph(other.id).snapshot.tokenUsage.totalTokens, 30);
  const published = store.publishGraph(connection.id, [{ id: null, baseRevision: 0, links: [], canvas: {
    title: 'Fixture', summary: 'Test-only graph', nodes: [{ id: 'node', type: 'question', title: 'Fixture', detail: 'Evidence',
      position: { x: 0, y: 0 }, confirmation: 'suggested', source: { session: 'fixture', turn: 'fixture', from: 'user', quote: 'Evidence' } }], relations: [],
  } }]);
  const topic = store.graph(connection.id, published.topics[0].id).snapshot;
  assert.equal(topic.tokenUsage, undefined);
  assert.throws(() => store.recordUsage(topic.id, known('topic-request')), /先接入/);
  assert.throws(() => store.recordUsage('f'.repeat(24), known('missing')), /先接入/);
  for (const event of [{ requestId: '../unsafe', usage: null }, { requestId: 'missing-usage' }, known('bad', -1),
    known('bad-cache', 1, 2, 10), known('overflow', Number.MAX_SAFE_INTEGER, 0, 0)]) {
    assert.throws(() => store.recordUsage(connection.id, event));
  }
  assert.equal(graph().tokenUsage.totalTokens, 120, 'invalid writes roll back the entire transaction');
});

test('snapshot validation distinguishes no usage, real zero and unknown, rejects duplicated topic/malformed totals', t => {
  const { store, connection, graph } = fixture(t);
  validateSnapshot(graph());
  store.recordUsage(connection.id, known('zero', 0, 0, 0));
  const snapshot = graph();
  validateSnapshot(snapshot);
  assert.equal(snapshot.tokenUsage.requests, 1);
  assert.equal(snapshot.tokenUsage.totalTokens, 0);
  for (const patch of [{ scope: 'user-chat' }, { totalTokens: 1 }, { requests: -1 },
    { requests: 0, unknownRequests: 0 }, { since: 'bad' }, { cachedInputTokens: 1 }]) {
    assert.throws(() => validateTokenUsage({ ...snapshot.tokenUsage, ...patch }));
  }
});

test('CLI usage reads stdin without activating, serving a graph, or exposing raw request IDs', t => {
  const { folder } = fixture(t);
  const env = { ...process.env, IDEALOOM_PRIVATE_DIR: join(folder, 'cli-private'), IDEALOOM_DATA_DIR: join(folder, 'cli-data'), IDEALOOM_NO_OPEN: '1' };
  const cli = (args, input) => spawnSync(process.execPath, ['src/harness-connect.js', ...args], {
    cwd: new URL('../', import.meta.url), env, encoding: 'utf8', input: input && JSON.stringify(input),
  });
  assert.equal(cli(['usage', 'fixture', '-'], known('not-attached')).status, 1);
  assert.equal(cli(['attach', 'fixture']).status, 0);
  const result = cli(['usage', 'fixture', '-'], known('real-native-id'));
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.snapshot.status, 'configured');
  assert.equal(receipt.snapshot.tokenUsage.totalTokens, 120);
  assert.equal(receipt.viewerUrl, undefined);
  assert.equal(result.stdout.includes('real-native-id'), false);
  assert.equal(cli(['usage', 'fixture'], { requestId: 'no-details', usage: null }).status, 0);
  const saved = JSON.parse(cli(['read', 'fixture']).stdout).snapshot;
  assert.equal(saved.tokenUsage.requests, 1);
  assert.equal(saved.tokenUsage.unknownRequests, 1);
});

test('HTTP usage ledger includes removed receipts without resurrecting cards; usage-only changes invalidate ETag', async t => {
  const { folder, store, directory, connection } = fixture(t);
  const server = startViewer({ port: 0, directory, web: join(folder, 'empty-web'), database: join(folder, 'private/capture.sqlite') });
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/loom`;
  let response = await fetch(url);
  const etag = response.headers.get('etag');
  store.recordUsage(connection.id, known('http-request'));
  store.flush();
  response = await fetch(url, { headers: { 'If-None-Match': etag } });
  assert.equal(response.status, 200);
  assert.notEqual(response.headers.get('etag'), etag);
  let data = await response.json();
  assert.equal(data.records[0].tokenUsage.totalTokens, 120);
  assert.equal(data.usageRecords[0].tokenUsage.totalTokens, 120);
  assert.equal(JSON.stringify(data).includes(createHash('sha256').update('http-request').digest('hex')), false);
  store.removeConnection(connection.id, directory);
  store.flush();
  data = await (await fetch(url)).json();
  assert.equal(data.records.length, 0);
  assert.equal(data.usageRecords[0].removed, true);
  assert.equal(data.usageRecords[0].tokenUsage.totalTokens, 120);
});
