import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const pluginName = 'idealoom';
export const pluginHookCommand = 'node "${PLUGIN_ROOT}/scripts/capture.mjs" hook';
export const pluginHooks = {
  description: 'IdeaLoom: archive only new user prompts and final responses after explicit setup and native hook review.',
  hooks: Object.fromEntries(['UserPromptSubmit', 'Stop'].map(event => [event, [{ hooks: [{
    type: 'command', command: pluginHookCommand, timeout: 10,
  }] }]])),
};
export const pluginStatePath = database => join(dirname(database), 'codex-plugin.json');
export const pluginArgsHash = args => createHash('sha256').update(JSON.stringify(args)).digest('hex');

// This verifies our own configured capture path, NOT Codex trust. Only Codex may
// approve/launch non-managed hooks. No hooks/config/trust file is written here.
export function validatePluginRoot(root) {
  const canonical = realpathSync(root);
  if (canonical !== resolve(root)) throw new Error('插件路径必须是已安装副本的真实绝对路径。');
  const manifest = JSON.parse(readFileSync(join(canonical, 'plugin.json'), 'utf8'));
  if (manifest.name !== pluginName || manifest.extensions?.['com.openai']?.hooks !== './hooks/hooks.json'
    || manifest.extensions?.['com.openai']?.onboardingSkill !== './skills/setup/SKILL.md') {
    throw new Error('IdeaLoom 插件 manifest 不匹配。');
  }
  const hooks = JSON.parse(readFileSync(join(canonical, 'hooks/hooks.json'), 'utf8'));
  if (JSON.stringify(hooks) !== JSON.stringify(pluginHooks)) throw new Error('IdeaLoom 插件 Hook 定义不匹配，需重新安装并原生审查。');
  return canonical;
}

export function hasCodexPluginCapture(args) {
  try {
    if (args.length !== 7 || args[0] !== '@global' || args[4] !== '@plugin'
      || typeof args[6] !== 'string' || !/^[a-f0-9-]{36}$/.test(args[6])) return false;
    const root = validatePluginRoot(args[5]);
    // Do not allow a separate runtime to borrow a plugin's activation record.
    if (fileURLToPath(new URL('./viewer-capture.js', import.meta.url)) !== join(root, 'runtime/src/viewer-capture.js')) return false;
    const state = JSON.parse(readFileSync(pluginStatePath(args[1]), 'utf8'));
    return state.version === 1 && state.enabled === true && state.root === root
      && state.argsHash === pluginArgsHash(args);
  } catch {
    return false;
  }
}
