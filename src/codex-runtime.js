import { parseModelJSON } from '../integrations/dsh-native/planner.js';
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeRequestUsage } from '../public/snapshot.js';

export function codexPath({ includeDesktop = false } = {}) {
  const override = process.env.IDEALOOM_CODEX_BIN;
  const candidates = override ? [resolve(override)]
    : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => resolve(dir, 'codex'));
  if (includeDesktop && !override && process.platform === 'darwin') {
    for (const applications of ['/Applications', join(homedir(), 'Applications')]) {
      candidates.push(join(applications, 'ChatGPT.app/Contents/Resources/codex-cli/bin/codex'));
    }
  }
  const available = [];
  for (const candidate of new Set(candidates)) {
    try {
      accessSync(candidate, constants.X_OK);
      available.push(candidate);
    } catch (error) {
      if (!['EACCES', 'ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
  }
  if (!available.length) throw new Error('找不到 Codex CLI，请通过 IDEALOOM_CODEX_BIN 指定可执行文件的绝对路径。');
  if (!includeDesktop || available.length === 1) return available[0];
  // Desktop and PATH can ship separate versions. Keep an explicit override authoritative.
  return available.map(path => {
    const run = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: 3000 });
    const version = run.stdout?.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? [0, 0, 0];
    return { path, version };
  }).sort(({ version: a }, { version: b }) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0].path;
}

export function withinProject(project, cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return false;
  const path = relative(project, realpathSync(cwd));
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

export const validId = value => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/i.test(value);
export const bounded = value => typeof value === 'string' ? value.trim().slice(0, 16_000) : '';

export async function readEvent() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2_000_000) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Parse only native exec JSONL usage for this fresh auxiliary invocation. Never
// read transcript files, model text, user-session totals or estimate from length.
export function createCodexUsageTracker(onUsage, identity = randomUUID()) {
  let buffer = '', dropping = false, started = false, ended = false, index = 0;
  let failure;
  const pending = new Set();
  const report = usage => {
    try {
      const result = onUsage?.({ requestId: `codex:${identity}:${index}`, usage });
      if (result && typeof result.then === 'function') {
        const handled = Promise.resolve(result).catch(() => {});
        pending.add(handled);
        void handled.then(() => pending.delete(handled));
      }
    } catch { /* Accounting must not interrupt the user's automatic capture. */ }
  };
  function start() {
    if (started) return;
    started = true;
    report(null); // Remains unknown if killed or the host never reports usage.
  }
  function line(text) {
    let event;
    try { event = JSON.parse(text); } catch { return; }
    if (event?.type === 'turn.started') {
      failure = undefined;
      if (ended) { index++; started = false; ended = false; }
      start();
    } else if (['turn.completed', 'turn.failed'].includes(event?.type) && !ended) {
      if (event.type === 'turn.failed') {
        // Only retain a fixed category. Native messages can contain private data.
        const message = String(event.error?.message ?? '');
        failure = /rate.limit|quota|\b429\b/i.test(message) ? 'CODEX_RATE_LIMIT'
          : /unauthorized|forbidden|authentication|\b40[13]\b/i.test(message) ? 'CODEX_AUTH'
          : /model_not_found|model .*not supported/i.test(message) ? 'CODEX_MODEL'
          : /stream disconnected|timed out|ECONNRESET|connection reset|\b50[234]\b/i.test(message) ? 'CODEX_TRANSIENT'
          : 'CODEX_EXEC';
      }
      start();
      const raw = event.usage;
      report(normalizeRequestUsage(raw && {
        inputTokens: raw.input_tokens, outputTokens: raw.output_tokens,
        cachedInputTokens: raw.cached_input_tokens ?? 0,
        ...(raw.total_tokens !== undefined && { totalTokens: raw.total_tokens }),
      }));
      ended = true;
    }
  }
  return {
    start,
    get failure() { return failure; },
    write(chunk) {
      // Ignore oversized item text lines without retaining them in memory.
      for (const part of String(chunk).split(/(?<=\n)/)) {
        const complete = part.endsWith('\n');
        if (!dropping) {
          if (buffer.length + part.length <= 65_536) buffer += part;
          else { buffer = ''; dropping = true; }
        }
        if (complete) {
          if (!dropping) line(buffer);
          buffer = ''; dropping = false;
        }
      }
    },
    finish() { if (buffer && !dropping) line(buffer); buffer = ''; dropping = false; },
    async drain() { await Promise.all([...pending]); },
  };
}

export async function runCodexExtraction(codex, model, schema, instructions, input, onUsage) {
  const folder = mkdtempSync(join(tmpdir(), 'idealoom-extract-'));
  try {
    const schemaPath = join(folder, 'schema.json');
    const outputPath = join(folder, 'result.json');
    writeFileSync(schemaPath, JSON.stringify(schema));
    const args = ['exec', '--json', '--ignore-user-config', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
      '--disable', 'hooks', '--disable', 'plugins', '--disable', 'shell_tool', '--disable', 'multi_agent',
      '-c', 'web_search="disabled"', '-c', 'model_reasoning_effort="low"', '-C', folder,
      '--output-schema', schemaPath, '--output-last-message', outputPath];
    if (model) args.push('--model', model);
    await new Promise((done, reject) => {
      const usage = createCodexUsageTracker(onUsage);
      const child = spawn(codex, ['--ask-for-approval', 'never', ...args, '-'], {
        stdio: ['pipe', 'pipe', 'ignore'], cwd: folder, timeout: 75_000,
      });
      child.once('spawn', usage.start);
      child.stdout.on('data', chunk => usage.write(chunk));
      child.once('error', reject);
      child.once('close', async (code, signal) => {
        usage.finish(); // Preserve reported consumption even if parsing or exec fails.
        await usage.drain();
        if (code === 0 && !usage.failure) return done();
        reject(Object.assign(new Error('codex-exec'), {
          code: usage.failure ?? (signal === 'SIGTERM' && child.killed ? 'CODEX_TIMEOUT' : 'CODEX_EXEC'),
        }));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(instructions + '\n\n' + JSON.stringify(input));
    });
    return parseModelJSON(readFileSync(outputPath, 'utf8'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

