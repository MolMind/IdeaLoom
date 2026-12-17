import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// Reuse the actual Host runtime, not a developer machine's Homebrew installation.
// Electron must run subprocess scripts as Node; descendants inherit this flag.
export function runtimeOptions(runtime = process, home = homedir()) {
  return {
    executable: runtime.execPath,
    env: {
      ...runtime.env,
      ...(runtime.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      IDEALOOM_NO_OPEN: '1',
    },
    privateDir: resolve(runtime.env.IDEALOOM_PRIVATE_DIR ?? join(home, '.idealoom')),
  };
}
