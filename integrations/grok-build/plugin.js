import { lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import manifest from './plugin.json' with { type: 'json' };

export const events = { desktop: ['beforeSubmitPrompt', 'afterAgentResponse', 'stop'],
  tui: ['UserPromptSubmit', 'Stop', 'StopFailure', 'StopCancelled'] };

const json = object => JSON.stringify(object, null, 2) + '\n';
const conflict = () => new Error('IdeaLoom 插件目录已有其他内容，请在 Grok Build 中核对插件。');

// Keep the runner in the verified distribution. Only the manifest and the
// activation-specific native hook declarations belong in the host profile.
function files(state, command) {
  const desktop = state.surface === 'desktop';
  const root = join(homedir(), desktop ? '.cursor/plugins/local' : '.grok/plugins', manifest.name);
  const metadata = join(root, desktop ? '.cursor-plugin/plugin.json' : 'plugin.json');
  const config = join(root, 'hooks/hooks.json');
  const handler = { type: 'command', command: command(state), timeout: 10 };
  const hooks = Object.fromEntries(events[state.surface].map(name =>
    [name, [desktop ? handler : { hooks: [handler] }]]));
  return { root, metadata, config, descriptor: json(manifest), content: json(desktop ? { version: 1, hooks } : { hooks }) };
}

function matches(path, content) {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() && realpathSync(path) === path
    && readFileSync(path, 'utf8') === content;
}

export function hasPlugin(state, command) {
  const f = files(state, command);
  return Boolean(matches(f.metadata, f.descriptor) && matches(f.config, f.content));
}

export function removePlugin(state, command) {
  const f = files(state, command);
  if (!lstatSync(f.root, { throwIfNoEntry: false })) return;
  if (!hasPlugin(state, command)) throw conflict();
  unlinkSync(f.config);
  unlinkSync(f.metadata);
  // Never recursively remove a profile folder, even if the plugin was ours.
  for (const dir of new Set([dirname(f.config), dirname(f.metadata), f.root])) {
    try { rmdirSync(dir); } catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
  }
}

export function installPlugin(state, previous, command, write) {
  const f = files(state, command);
  if (lstatSync(f.root, { throwIfNoEntry: false })) {
    if (previous?.delivery !== 'plugin' || previous.surface !== state.surface || !hasPlugin(previous, command)) throw conflict();
    const old = files(previous, command);
    write(f.config, JSON.parse(f.content), old.content);
    return () => write(f.config, JSON.parse(old.content), f.content);
  }
  const parent = dirname(f.root);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) throw conflict();
  mkdirSync(f.root, { mode: 0o700 });
  const created = [f.root];
  try {
    // Write the manifest last so a watching editor never loads a partial plugin.
    for (const [path, content] of [[f.config, f.content], [f.metadata, f.descriptor]]) {
      const dir = dirname(path);
      if (dir !== f.root) { mkdirSync(dir, { mode: 0o700 }); created.push(dir); }
      writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
      created.push(path);
    }
    return () => removePlugin(state, command);
  } catch (error) {
    for (const path of created.reverse()) {
      try { lstatSync(path).isDirectory() ? rmdirSync(path) : unlinkSync(path); } catch { /* Keep unrelated files. */ }
    }
    throw error;
  }
}
