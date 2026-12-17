import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createCodexUsageTracker, runCodexExtraction } from '../src/codex-runtime.js';

// Native-format fixtures only: no actual Codex, model call, profile, transcript,
// personal history, native host, viewer service or persisted usage ledger.
const native = (type, usage) => JSON.stringify({ type, ...(usage === undefined ? {} : { usage }) });
const complete = (input_tokens = 20, output_tokens = 7, cached_input_tokens = 8) =>
  native('turn.completed', { input_tokens, output_tokens, cached_input_tokens });
const usage = (inputTokens = 20, outputTokens = 7, cachedInputTokens = 8) =>
  ({ inputTokens, outputTokens, cachedInputTokens, totalTokens: inputTokens + outputTokens });
const capture = (identity = 'isolated-test') => {
  const updates = [];
  const ledger = new Map();
  const tracker = createCodexUsageTracker(record => {
    updates.push(record);
    ledger.set(record.requestId, record.usage);
  }, identity);
  return { tracker, updates, ledger };
};

test('Codex native input includes cache hits; total never adds cached input twice', () => {
  const { tracker, updates, ledger } = capture();
  tracker.start();
  tracker.write(native('turn.started') + '\n');
  tracker.write(complete() + '\n');
  tracker.finish();
  assert.deepEqual(updates, [
    { requestId: 'codex:isolated-test:0', usage: null },
    { requestId: 'codex:isolated-test:0', usage: usage() },
  ]);
  assert.deepEqual([...ledger.values()], [usage()]);
  assert.equal(ledger.values().next().value.totalTokens, 27, 'cached 8 is already in input 20');
});

test('Codex JSONL accepts split chunks, multiple lines, CRLF and an unterminated tail', () => {
  const { tracker, updates } = capture();
  const stream = native('thread.started') + '\n' + native('turn.started') + '\r\n' + complete();
  for (let offset = 0; offset < stream.length; offset += 3) tracker.write(Buffer.from(stream.slice(offset, offset + 3)));
  assert.equal(updates.length, 1, 'tail is not complete until finish');
  tracker.finish();
  tracker.finish();
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[1].usage, usage());
});

test('malformed, unrelated item text and oversized JSONL are ignored, then parsing resumes', () => {
  const { tracker, updates } = capture();
  tracker.start();
  tracker.write('{not-json}\nnull\n[]\n');
  tracker.write(JSON.stringify({ type: 'item.completed', item: { text: complete(999, 999, 0) },
    usage: { input_tokens: 999, output_tokens: 999 } }) + '\n');
  tracker.write(JSON.stringify({ type: 'thread.started', usage: { input_tokens: 999, output_tokens: 999 } }) + '\n');
  // Cross the bounded buffer in separate chunks, then finish the dropped line.
  tracker.write('{"type":"item.completed","item":{"text":"');
  tracker.write('x'.repeat(40_000));
  tracker.write('x'.repeat(40_000));
  tracker.write('"}}\n' + complete(11, 2, 3) + '\n');
  // Also drop a single oversized unterminated line, without treating text as events.
  tracker.write('x'.repeat(70_000));
  tracker.finish();
  assert.deepEqual(updates.map(record => record.usage), [null, usage(11, 2, 3)]);
});

test('terminal-only usage is accepted; duplicate terminals do not count twice and new turns get new IDs', () => {
  const { tracker, updates, ledger } = capture('multi-turn');
  tracker.write(complete(10, 1, 2) + '\n');
  tracker.write(complete(900, 900, 0) + '\n' + native('turn.failed') + '\n');
  tracker.write(native('turn.started') + '\n' + native('turn.started') + '\n');
  tracker.write(complete(30, 4, 3) + '\n' + complete(30, 4, 3) + '\n');
  tracker.finish();
  assert.deepEqual(updates.map(record => record.requestId), [
    'codex:multi-turn:0', 'codex:multi-turn:0', 'codex:multi-turn:1', 'codex:multi-turn:1',
  ]);
  assert.deepEqual([...ledger.values()], [usage(10, 1, 2), usage(30, 4, 3)]);
});

test('failed or missing native usage remains unknown, while explicit zero is real zero', () => {
  for (const terminal of [undefined, native('turn.failed'), native('turn.completed')]) {
    const { tracker, ledger } = capture();
    tracker.start();
    if (terminal) tracker.write(terminal + '\n');
    tracker.finish();
    assert.deepEqual([...ledger.values()], [null]);
  }
  const { tracker, ledger } = capture();
  tracker.write(native('turn.failed', { input_tokens: 2, output_tokens: 1, cached_input_tokens: 0 }) + '\n');
  tracker.write(native('turn.started') + '\n' + complete(0, 0, 0));
  tracker.finish();
  assert.deepEqual([...ledger.values()], [usage(2, 1, 0), usage(0, 0, 0)]);
});

test('invalid, fractional, unsafe, overflowing or inconsistent native counts are unknown, never zero', () => {
  const invalid = [
    {}, { input_tokens: 1 }, { output_tokens: 1 },
    { input_tokens: '10', output_tokens: 1 },
    { input_tokens: -1, output_tokens: 1 },
    { input_tokens: 1.25, output_tokens: 1 },
    { input_tokens: 1, output_tokens: 0.5 },
    { input_tokens: 1, output_tokens: 1, cached_input_tokens: -1 },
    { input_tokens: 1, output_tokens: 1, cached_input_tokens: 2 },
    { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0.25 },
    { input_tokens: Number.MAX_SAFE_INTEGER + 1, output_tokens: 0 },
    { input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 },
    { input_tokens: 1, output_tokens: 1, total_tokens: 3 },
    { input_tokens: 1, output_tokens: 1, total_tokens: '2' },
    { input_tokens: 1, output_tokens: 1, total_tokens: null },
  ];
  for (const raw of invalid) {
    const { tracker, ledger } = capture();
    tracker.write(native('turn.completed', raw) + '\n');
    tracker.finish();
    assert.deepEqual([...ledger.values()], [null], JSON.stringify(raw));
  }
  const { tracker, ledger } = capture();
  tracker.write(native('turn.completed', { input_tokens: 1, output_tokens: 2, total_tokens: 3 }));
  tracker.finish();
  assert.deepEqual([...ledger.values()], [usage(1, 2, 0)]);
});

test('synchronously failing or absent usage callbacks do not interrupt parsing', () => {
  let calls = 0;
  const tracker = createCodexUsageTracker(() => { calls++; throw new Error('isolated accounting failure'); }, 'throws');
  assert.doesNotThrow(() => {
    tracker.start();
    tracker.write(complete() + '\n' + native('turn.started') + '\n' + complete(0, 0, 0));
    tracker.finish();
  });
  assert.equal(calls, 4);
  const optional = createCodexUsageTracker();
  assert.doesNotThrow(() => { optional.start(); optional.write(complete()); optional.finish(); });
});

test('tracker drain awaits asynchronous callbacks and contains rejected promises', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let finished = 0;
  const tracker = createCodexUsageTracker(async record => {
    await gate;
    finished++;
    if (record.usage) throw new Error('async accounting failure');
  }, 'async-callback');
  tracker.start();
  tracker.write(complete());
  tracker.finish();
  let drained = false;
  const draining = tracker.drain().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  assert.equal(finished, 0);
  release();
  await draining;
  assert.equal(finished, 2);
  await tracker.drain();
});

const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function fakeCodex(t) {
  const tempRoot = realpathSync(tmpdir());
  const folder = realpathSync(mkdtempSync(join(tempRoot, 'idealoom-codex-usage-')));
  t.after(() => {
    // Delete only the checked exact isolated fixture directory, never a profile.
    assert.equal(dirname(folder), tempRoot);
    assert.ok(basename(folder).startsWith('idealoom-codex-usage-'));
    rmSync(folder, { recursive: true, force: true });
  });
  const executable = join(folder, 'fake-codex');
  const script = join(folder, 'fake-codex.cjs');
  const invocation = join(folder, 'invocation.json');
  writeFileSync(script, `
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const data = JSON.parse(input.slice(input.indexOf('\\n\\n') + 2));
const outputPath = args[args.indexOf('--output-last-message') + 1];
const schemaPath = args[args.indexOf('--output-schema') + 1];
fs.writeFileSync(${JSON.stringify(invocation)}, JSON.stringify({ args, input, cwd: process.cwd(),
  requestedCwd: fs.realpathSync(args[args.indexOf('-C') + 1]),
  schema: JSON.parse(fs.readFileSync(schemaPath, 'utf8')) }));
fs.writeFileSync(outputPath, data.badResult ? 'not JSON' : JSON.stringify({ result: 'from actual result file' }));
const terminal = { type: data.failed ? 'turn.failed' : 'turn.completed',
  ...(data.noUsage ? {} : { usage: { input_tokens: 20, output_tokens: 7, cached_input_tokens: 8 } }) };
const stream = JSON.stringify({ type: 'turn.started' }) + '\\n'
  + JSON.stringify({ type: 'item.completed', item: { text: 'not the extraction result' } }) + '\\n'
  + (data.noTerminal ? '' : JSON.stringify(terminal));
// A true subprocess stdout stream, including an unterminated terminal line.
process.stdout.write(stream.slice(0, 17));
process.stdout.write(stream.slice(17));
process.exitCode = data.exitCode || 0;
`);
  writeFileSync(executable, '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ' + shellQuote(process.execPath)
    + ' ' + shellQuote(script) + ' "$@"\n', { mode: 0o700 });
  return { executable, invocation };
}

const integration = { skip: process.platform === 'win32', timeout: 10_000 };
const schema = { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] };

test('runCodexExtraction spawns --json, preserves isolation arguments and parses the real result file', integration, async t => {
  const fixture = fakeCodex(t);
  const records = [];
  const result = await runCodexExtraction(fixture.executable, 'fixture-model', schema, 'fixture instructions',
    { harmless: true }, record => records.push(record));
  assert.deepEqual(result, { result: 'from actual result file' });
  const call = JSON.parse(readFileSync(fixture.invocation, 'utf8'));
  assert.ok(call.args.includes('--json'));
  assert.ok(call.args.includes('--ephemeral'));
  assert.ok(call.args.includes('--ignore-user-config'));
  assert.ok(call.args.includes('--output-last-message'));
  assert.equal(call.args[call.args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(call.args[call.args.indexOf('--model') + 1], 'fixture-model');
  assert.equal(call.requestedCwd, call.cwd, '-C and spawn cwd resolve to the same isolated directory');
  assert.deepEqual(call.schema, schema);
  assert.equal(call.input, 'fixture instructions\n\n{"harmless":true}');
  assert.deepEqual(records.map(record => record.usage), [null, usage()]);
  assert.equal(records[0].requestId, records[1].requestId);
});

test('nonzero/failed Codex subprocess reports real usage even when extraction rejects', integration, async t => {
  const fixture = fakeCodex(t);
  const records = [];
  await assert.rejects(runCodexExtraction(fixture.executable, null, schema, 'instructions',
    { exitCode: 7, failed: true }, record => records.push(record)), /codex-exec/);
  assert.deepEqual(records.map(record => record.usage), [null, usage()]);
});

test('missing usage and killed-equivalent no-terminal subprocesses remain unknown, not fabricated zero', integration, async t => {
  const fixture = fakeCodex(t);
  for (const input of [{ exitCode: 8, noUsage: true, failed: true }, { exitCode: 9, noTerminal: true }]) {
    const ledger = new Map();
    await assert.rejects(runCodexExtraction(fixture.executable, null, schema, 'instructions', input,
      record => ledger.set(record.requestId, record.usage)), /codex-exec/);
    assert.deepEqual([...ledger.values()], [null]);
  }
});

test('runCodexExtraction awaits asynchronous usage callbacks before success or nonzero-exit rejection', integration, async t => {
  const fixture = fakeCodex(t);
  for (const exitCode of [0, 6]) {
    let release, notifyTerminal;
    const gate = new Promise(resolve => { release = resolve; });
    const terminal = new Promise(resolve => { notifyTerminal = resolve; });
    let completedCallbacks = 0, settled = false;
    const extracting = runCodexExtraction(fixture.executable, null, schema, 'instructions', { exitCode }, async record => {
      if (record.usage) notifyTerminal();
      await gate;
      completedCallbacks++;
      if (exitCode) throw new Error('asynchronous accounting rejection');
    });
    const outcome = extracting.then(value => { settled = true; return { value }; }, error => {
      settled = true;
      return { error };
    });
    // The native terminal is an unterminated tail, so this callback was invoked
    // by finish() in child.close. Extraction must still wait for callback drain.
    await terminal;
    await Promise.resolve();
    assert.equal(settled, false);
    assert.equal(completedCallbacks, 0);
    release();
    const result = await outcome;
    assert.equal(completedCallbacks, 2);
    if (exitCode) assert.match(result.error?.message ?? '', /codex-exec/);
    else assert.deepEqual(result.value, { result: 'from actual result file' });
  }
});

test('invalid result JSON still reports native usage; callback throw cannot block a good result', integration, async t => {
  const fixture = fakeCodex(t);
  const records = [];
  await assert.rejects(runCodexExtraction(fixture.executable, null, schema, 'instructions',
    { badResult: true }, record => records.push(record)), SyntaxError);
  assert.deepEqual(records.map(record => record.usage), [null, usage()]);
  let callbacks = 0;
  const result = await runCodexExtraction(fixture.executable, null, schema, 'instructions', {}, () => {
    callbacks++;
    throw new Error('accounting is unavailable');
  });
  assert.deepEqual(result, { result: 'from actual result file' });
  assert.equal(callbacks, 2);
  assert.deepEqual(await runCodexExtraction(fixture.executable, null, schema, 'instructions', {}), result,
    'sixth callback remains optional');
});
