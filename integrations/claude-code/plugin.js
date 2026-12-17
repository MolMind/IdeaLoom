import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

export const events = ['UserPromptSubmit', 'Stop', 'StopFailure'];

const settingsPath = () => join(homedir(), '.claude', 'settings.json');
const json = object => JSON.stringify(object, null, 2) + '\n';

function readSettings() {
  const path = settingsPath();
  try {
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) throw new Error('Claude 设置不是普通文件。');
    return { path, raw: readFileSync(path, 'utf8') };
  } catch (error) {
    if (error.code === 'ENOENT') return { path, raw: undefined };
    throw error;
  }
}

function parseSettings(raw) {
  if (raw === undefined) return {};
  const config = JSON.parse(raw);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Claude 设置格式不兼容。');
  if ('hooks' in config && (typeof config.hooks !== 'object' || Array.isArray(config.hooks) || !config.hooks)) {
    throw new Error('Claude Hook 配置格式不兼容。');
  }
  return config;
}

function writeAtomic(path, value, original) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    if (value !== undefined) writeFileSync(tmp, typeof value === 'string' ? value : json(value), { flag: 'wx', mode: 0o600 });
    const current = (() => {
      try { return readFileSync(path, 'utf8'); } catch (error) {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      }
    })();
    if (current !== original) throw new Error('Claude 设置已经改变，请重新检查。');
    if (value === undefined) rmSync(path, { force: true });
    else renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}

function handler(command) {
  return { hooks: [{ type: 'command', command, timeout: 10 }] };
}

function ours(item, command) {
  return Array.isArray(item?.hooks) && item.hooks.some(entry => entry?.command === command);
}

export function installed(command) {
  const { raw } = readSettings();
  if (raw === undefined) return false;
  const hooks = parseSettings(raw).hooks ?? {};
  return events.every(name => Array.isArray(hooks[name]) && hooks[name].some(item => ours(item, command)));
}

export function removeHooks(command) {
  const { path, raw } = readSettings();
  if (raw === undefined) return;
  const config = parseSettings(raw);
  const hooks = config.hooks ??= {};
  for (const name of events) {
    if (!Array.isArray(hooks[name])) continue;
    hooks[name] = hooks[name].filter(item => !ours(item, command));
    if (!hooks[name].length) delete hooks[name];
  }
  const empty = Object.keys(hooks).length === 0;
  if (empty) delete config.hooks;
  writeAtomic(path, Object.keys(config).length ? config : undefined, raw);
}

export function installHooks(command, write = writeAtomic) {
  const { path, raw } = readSettings();
  const config = parseSettings(raw);
  const hooks = config.hooks ??= {};
  for (const name of events) {
    if (name in hooks && !Array.isArray(hooks[name])) throw new Error('Claude Hook 事件格式不兼容。');
    const list = hooks[name] ??= [];
    if (list.some(item => ours(item, command))) continue;
    if (JSON.stringify(list).includes('idealoom-claude-code') || JSON.stringify(list).includes('/claude-code/capture.js')) {
      throw new Error('存在其他 IdeaLoom Claude Code Hook，请先核实来源。');
    }
    list.push(handler(command));
  }
  write(path, config, raw);
  return () => removeHooks(command);
}
