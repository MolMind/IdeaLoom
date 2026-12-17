import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { parseModelJSON } from '../dsh-native/planner.js';
import { normalizeRequestUsage } from '../../public/snapshot.js';
import { bounded, validId } from '../../src/codex-runtime.js';

const options = ['--print', '--output-format', '--json-schema', '--tools', '--permission-mode', '--bare'];

export function claudePath() {
  const override = process.env.IDEALOOM_CLAUDE_BIN;
  const paths = override ? [override] : [
    '/usr/local/bin/claude',
    join(homedir(), '.local/bin/claude'),
    ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'claude')),
  ];
  for (const file of new Set(paths)) {
    if (!isAbsolute(file)) continue;
    try { accessSync(file, constants.X_OK); } catch { continue; }
    const result = spawnSync(file, ['--help'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0 && /Claude Code/i.test(result.stdout + result.stderr)
      && options.every(option => (result.stdout + result.stderr).includes(option))) return file;
  }
  throw new Error('需要支持结构化输出的 Claude Code CLI。请检查 claude --help 和登录状态。');
}

export function captureEvent(store, id, event) {
  if (!event || event.agent_id || event.agent_type || event.parent_session_id || event.is_background_agent) return false;
  const session = event.session_id;
  if (!validId(session)) return false;
  const name = event.hook_event_name;
  if (name === 'UserPromptSubmit') {
    const prompt = bounded(event.prompt);
    if (prompt) store.rememberOpen(id, session, prompt);
    return false;
  }
  if (name === 'StopFailure') {
    store.cancelOpen(id, session);
    return false;
  }
  if (name === 'Stop') {
    if (event.stop_hook_active) return false;
    const answer = bounded(event.last_assistant_message);
    if (answer) return store.readyOpen(id, session, answer, '');
  }
  return false;
}

function usageOf(usage) {
  if (!usage) return null;
  const input = usage.input_tokens ?? usage.inputTokens;
  const output = usage.output_tokens ?? usage.outputTokens;
  const cached = usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? 0;
  if (![input, output, cached].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return normalizeRequestUsage({
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    totalTokens: usage.total_tokens ?? usage.totalTokens ?? (input + output),
  });
}

export function extract(claude, schema, instructions, input, onUsage) {
  const folder = mkdtempSync(join(tmpdir(), 'idealoom-claude-'));
  const requestId = 'claude-code:' + randomUUID();
  try {
    const path = join(folder, 'prompt.txt');
    const body = instructions + '\n\n' + JSON.stringify(input);
    writeFileSync(path, body, { mode: 0o600, flag: 'wx' });
    onUsage({ requestId, usage: null });
    const result = spawnSync(claude, [
      '-p', '--bare', '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      '--tools', '', '--permission-mode', 'dontAsk', '--no-session-persistence',
    ], {
      cwd: folder,
      env: { ...process.env, IDEALOOM_CLAUDE_AUXILIARY: '1' },
      encoding: 'utf8',
      input: body,
      timeout: 75000,
      killSignal: 'SIGKILL',
      maxBuffer: 4_000_000,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let response;
    try { response = JSON.parse(result.stdout); } catch { /* Never log model output. */ }
    const usage = usageOf(response?.usage);
    if (usage) onUsage({ requestId, usage });
    if (result.status !== 0 || !response || response.is_error || response.type === 'error') {
      throw Object.assign(new Error('Claude Code 整理失败。'), {
        code: result.error?.code === 'ETIMEDOUT' ? 'CLAUDE_TIMEOUT' : 'CLAUDE_EXEC',
      });
    }
    const output = response.structured_output ?? response.structuredOutput
      ?? response.result ?? response.text;
    return typeof output === 'string' ? parseModelJSON(output) : output;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
