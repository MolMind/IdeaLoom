import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const codexCaptureScript = fileURLToPath(new URL('./codex-capture.js', import.meta.url));
export const codexHookEvents = ['UserPromptSubmit', 'Stop'];
export const shellWord = value => "'" + value.replaceAll("'", "'\\''") + "'";
export const codexHookPath = project => join(project, '.codex', 'hooks.json');

export function readCodexHookConfig(project, filename = codexHookPath(project)) {
  try { return JSON.parse(readFileSync(filename, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export function hasCodexCapture(project, matches, filename) {
  const hooks = readCodexHookConfig(project, filename).hooks;
  return codexHookEvents.every(event => hooks?.[event]?.some(group => group.hooks.some(
    handler => handler.type === 'command' && matches(handler.command))));
}

export function codexCaptureConfigured(project, database) {
  const prefix = [shellWord(codexCaptureScript), 'hook', shellWord(project), shellWord(database)].join(' ');
  try {
    return hasCodexCapture(project, command => typeof command === 'string' && command.includes(' ' + prefix + ' '));
  } catch {
    return false;
  }
}
