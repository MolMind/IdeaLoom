import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { acceptPlan, planCanvas, planGraph } from '../src/viewer-plan.js';

const job = { session: 'session_current', turn: 'turn_current', prompt: '请整理现有知识的位置。', answer: '保留已有内容。' };
const canvas = { title: '存储设计', summary: '保留本地存储决定。', nodes: [{
  id: 'storage_1', type: '决定', title: '本地存储', detail: '使用 SQLite。', confirmation: 'confirmed',
  position: { x: 17, y: -28 },
  source: { session: 'session_old', turn: 'turn_old', from: 'user', quote: '使用 SQLite。' },
}], relations: [] };
const moved = { ...canvas, nodes: [{ ...canvas.nodes[0], position: { x: -271, y: 163 } }] };

function assertPolicy(instructions) {
  for (const phrase of ["topic's dominant knowledge language", 'canvas/card titles, summary, detail, card type',
    'relation kind', 'cross-topic link kind', '问题、方案、回应、实现依据',
    'not problem/proposal/addresses/reports_implementation_of', 'Keep ASCII machine IDs unchanged',
    'semantic decision, not a uniform grid or fixed coordinate slots', '238 × 115',
    'supported relations', 'central idea and hierarchy', 'distinct alternative branches',
    'evidence near its claims and conclusions', 'readable edge corridors', 'minimize crossings',
    'avoid card overlap', 'Preserve unaffected user/Harness coordinates', 'place new cards intentionally',
    'spatial-only edit is valid', 'without rewriting semantics, confirmation or source objects',
    'Never invent provenance', 'confirmed']) {
    assert.ok(instructions.includes(phrase), `missing instruction: ${phrase}`);
  }
  assert.doesNotMatch(instructions, /roughly 340|190 vertical spacing/);
}

// Fake CLI only captures extraction input and returns fixtures. It never invokes a model,
// adapter, native event, graph publisher, installed plugin or user profile.
function mockCodex(t, responses) {
  const folder = mkdtempSync(join(tmpdir(), 'idealoom-graph-policy-'));
  assert.ok(isAbsolute(folder) && folder.startsWith(join(tmpdir(), 'idealoom-graph-policy-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const executable = join(folder, 'mock-codex');
  const capture = join(folder, 'capture.json');
  writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const capture = ${JSON.stringify(capture)};
const calls = fs.existsSync(capture) ? JSON.parse(fs.readFileSync(capture, 'utf8')) : [];
const input = fs.readFileSync(0, 'utf8');
const split = input.indexOf('\\n\\n');
calls.push({ instructions: input.slice(0, split), data: JSON.parse(input.slice(split + 2)) });
fs.writeFileSync(capture, JSON.stringify(calls));
const responses = ${JSON.stringify(responses)};
fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message') + 1], JSON.stringify(responses[calls.length - 1]));
`, { mode: 0o700 });
  return { executable, calls: () => JSON.parse(readFileSync(capture, 'utf8')) };
}

test('Codex legacy extraction receives language and semantic-layout policy and accepts position-only edits', async t => {
  const mock = mockCodex(t, [{ canvas: moved }]);
  const result = await planCanvas(mock.executable, null, canvas, job);
  assertPolicy(mock.calls()[0].instructions);
  assert.deepEqual(result, moved);
  assert.deepEqual(result.nodes[0].source, canvas.nodes[0].source);
});

test('Codex graph extraction receives policy and routes intentional spatial-only edits without semantic inflation', async t => {
  const mock = mockCodex(t, [{holds:[],clearHolds:[],overviewLinks:[],topics:[{
    id:'storage_topic',reason:'整理布局',title:'',summary:'',nodes:[],moves:[{id:'storage_1',x:-271,y:163}],
    removeNodes:[],addRelations:[],removeRelations:[],addLinks:[],removeLinks:[],resolves:[],
  }]}]);
  const graph = { topics: [{ id: 'storage_topic', title: canvas.title, summary: canvas.summary,
    editable: true, revision:7, cards:canvas.nodes, updatedAt: '2026-12-11' }] };
  const result = await planGraph(mock.executable, null, graph, () => ({ revision: 7, canvas, links: [] }), job);
  const calls = mock.calls();
  assert.equal(calls.length,1);
  assertPolicy(calls[0].instructions);
  assert.deepEqual(calls[0].data.candidates[0].cards[0].position,canvas.nodes[0].position);
  assert.deepEqual(result.topics,[{id:'storage_topic',baseRevision:7,reason:'整理布局',canvas:moved,links:[]}]);
  assert.deepEqual(result.topics[0].canvas.nodes[0].source, canvas.nodes[0].source);
});

test('spatial edits do not exempt substantive edits from current-turn provenance checks', () => {
  assert.throws(() => acceptPlan({ canvas: { ...moved, nodes: [{ ...moved.nodes[0], detail: '改成远程数据库。' }] } },
    canvas, job), /引文/);
});
