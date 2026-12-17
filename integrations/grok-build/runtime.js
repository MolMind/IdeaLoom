import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { parseModelJSON } from '../dsh-native/planner.js';
import { normalizeRequestUsage } from '../../public/snapshot.js';
import { bounded, validId } from '../../src/codex-runtime.js';

const options = ['--prompt-file', '--json-schema', '--output-format', '--tools', '--deny', '--max-turns',
  '--no-memory', '--no-subagents', '--disable-web-search', '--permission-mode'];

export function grokPath() {
  const override = process.env.IDEALOOM_GROK_BIN;
  const paths = override ? [override] : [join(homedir(), '.grok/bin/grok'),
    ...(process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'grok'))];
  for (const file of new Set(paths)) {
    if (!isAbsolute(file)) continue;
    try { accessSync(file, constants.X_OK); } catch { continue; }
    const result = spawnSync(file, ['--help'], { encoding: 'utf8', timeout: 5000 });
    if (result.status === 0 && /Grok Build/i.test(result.stdout)
      && options.every(option => result.stdout.includes(option))) return file;
  }
  throw new Error('需要支持结构化输出的 Grok Build CLI。请检查 grok --help 和登录状态。');
}

// Each client has a different contract. TUI can also read ~/.cursor/hooks.json,
// so never infer a surface from a common event name or session alone.
export function captureEvent(store, id, surface, event) {
  if (!event || event.subagentType || event.subagent_type || event.parent_session_id || event.parentSessionId
    || event.parent_conversation_id || event.is_background_agent || event.isReplay) return false;
  const desktop = surface === 'desktop';
  const session = desktop ? event.conversation_id : event.sessionId;
  const turn = desktop ? event.generation_id : event.promptId;
  if (!validId(session) || !validId(turn)) return false;
  const name = desktop ? event.hook_event_name : event.hookEventName;
  if (name === (desktop ? 'beforeSubmitPrompt' : 'user_prompt_submit')) {
    const prompt = bounded(event.prompt);
    if (prompt) store.remember(id, session, turn, prompt);
    return false;
  }
  if (desktop) {
    if (name === 'afterAgentResponse') return store.desktopTurn(id, session, turn, 'response', bounded(event.text));
    if (name === 'stop') return store.desktopTurn(id, session, turn, event.status === 'completed' ? 'completed' : 'cancel');
  } else {
    if (['stop_failure', 'stop_cancelled'].includes(name) || (name === 'stop' && event.status && event.status !== 'completed')) {
      return store.desktopTurn(id, session, turn, 'cancel');
    }
    const answer = bounded(event.lastAssistantMessage);
    if (name === 'stop' && answer) return store.ready(id, session, turn, answer, '');
  }
  return false;
}

function usageOf(usage) {
  if (!usage) return null;
  const { input_tokens: fresh, cache_read_input_tokens: cached = 0, cache_creation_input_tokens: written = 0 } = usage;
  if (![fresh, cached, written].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return normalizeRequestUsage({ inputTokens: fresh + cached + written, cachedInputTokens: cached,
    outputTokens: usage.output_tokens, totalTokens: usage.total_tokens });
}

// Run only in the detached worker. Never pass conversation text in argv,
// expose the caller's project as cwd, or re-capture auxiliary CLI sessions.
export function extract(grok, schema, instructions, input, onUsage) {
  const folder = mkdtempSync(join(tmpdir(), 'idealoom-grok-'));
  const requestId = 'grok-build:' + randomUUID();
  try {
    const path = join(folder, 'prompt.txt');
    writeFileSync(path, instructions + '\n\n' + JSON.stringify(input), { mode: 0o600, flag: 'wx' });
    onUsage({ requestId, usage: null });
    const result = spawnSync(grok, ['--prompt-file', path, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
      '--tools', '', '--deny', '*', '--permission-mode', 'dontAsk', '--max-turns', '1',
      '--no-memory', '--no-subagents', '--disable-web-search'], {
      cwd: folder, env: { ...process.env, IDEALOOM_GROK_AUXILIARY: '1' }, encoding: 'utf8',
      timeout: 75000, killSignal: 'SIGKILL', maxBuffer: 4_000_000, stdio: ['ignore', 'pipe', 'ignore'],
    });
    let response;
    try { response = JSON.parse(result.stdout); } catch { /* Never log model output. */ }
    const usage = usageOf(response?.usage);
    if (usage) onUsage({ requestId, usage });
    if (result.status !== 0 || !response || response.type === 'error' || response.is_error ||
      (response.stopReason && !['end_turn', 'stop', 'completed'].includes(response.stopReason))) {
      throw Object.assign(new Error('Grok Build 整理失败。'), { code: result.error?.code === 'ETIMEDOUT' ? 'GROK_TIMEOUT' : 'GROK_EXEC' });
    }
    const output = response.structured_output ?? response.structuredOutput ?? response.text;
    return typeof output === 'string' ? parseModelJSON(output) : output;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
