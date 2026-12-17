import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { pluginHooks } from '../src/codex-plugin-state.js';
import { catalogForDistribution, harnessCatalog } from '../resources/harness-catalog.js';

const requiredRuntime = ['package.json', 'src/viewer-capture.js', 'src/viewer-capture-store.js',
  'src/viewer-plan.js', 'integrations/dsh-native/desktop-core.js', 'integrations/dsh-native/planner.js', 'integrations/dsh-native/snapshot.js', 'src/codex-hooks.js', 'src/codex-runtime.js', 'src/recall.js', 'src/harness-connect.js',
  'src/viewer-device.js', 'src/loom-viewer-server.js', 'src/loom-viewer-launch.js',
  'src/codex-plugin-state.js', 'src/codex-plugin-runtime.js', 'public/snapshot.js'];
const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value);
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

// Small deterministic POSIX ustar writer: no install scripts, symlinks, shell,
// host-dependent tar executable, or dependencies. All entries are regular files.
export function archiveFiles(files) {
  const chunks = [];
  for (const [name, content] of [...files].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
    const header = Buffer.alloc(512);
    let filename = name, prefix = '';
    if (Buffer.byteLength(filename) > 100) {
      const split = filename.lastIndexOf('/');
      prefix = filename.slice(0, split); filename = filename.slice(split + 1);
    }
    if (Buffer.byteLength(filename) > 100 || Buffer.byteLength(prefix) > 155) throw new Error('插件归档路径过长：' + name);
    header.write(filename, 0, 100);
    const octal = (value, offset, width) => header.write(value.toString(8).padStart(width - 1, '0') + '\0', offset, width);
    octal(0o600, 100, 8); octal(0, 108, 8); octal(0, 116, 8);
    octal(content.length, 124, 12); octal(0, 136, 12);
    header.fill(0x20, 148, 156); header.write('0', 156); header.write('ustar\0', 257); header.write('00', 263);
    header.write(prefix, 345, 155);
    const checksum = header.reduce((sum, value) => sum + value, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    chunks.push(header, content, Buffer.alloc((512 - content.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]), { level: 9 });
}

/** Build a portable plugin plus a local marketplace. Pure output: never installs. */
export async function buildCodexPlugin({ kit, installer, version = harnessCatalog.adapters.find(a=>a.id==='codex').packageVersion }) {
  if (!kit || !installer || !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) throw new Error('需要完整 kit、installer 与 semver version。');
  for (const name of requiredRuntime) if (!(name in kit)) throw new Error('Codex 插件缺少共享运行时：' + name);
  // A manifest-only package would appear installable but never capture safely.
  if (!bytes(kit['src/viewer-capture.js']).toString().includes('hasCodexPluginCapture')) {
    throw new Error('共享采集器尚未接入插件配置校验。');
  }
  const files = new Map();
  const plugin = 'plugins/idealoom/';
  const template = name => readFile(new URL('../integrations/codex/' + name, import.meta.url));
  const manifest = JSON.parse(await template('plugin.json'));
  manifest.version = version;
  files.set(plugin + 'plugin.json', json(manifest));
  files.set(plugin + 'hooks/hooks.json', json(pluginHooks));
  files.set(plugin + 'scripts/capture.mjs', Buffer.from(
    "import { fileURLToPath } from 'node:url';\nimport { runCodexPlugin } from '../runtime/src/codex-plugin-runtime.js';\nawait runCodexPlugin(fileURLToPath(new URL('../', import.meta.url)).replace(/\\/$/, ''), process.argv.slice(2));\n"));
  files.set(plugin + 'skills/setup/SKILL.md', await template('skills/setup/SKILL.md'));
  files.set(plugin + 'skills/recall/SKILL.md', await template('skills/recall/SKILL.md'));
  files.set(plugin + 'README.md', await template('README.md'));
  for (const name of ['harness-quick-start.txt', 'harness-codex.txt', 'harness-deepseek.txt', 'harness-grok-build.txt', 'harness-verification.txt', 'harness-native-protocol.txt']) {
    files.set(plugin + 'docs/' + name, await readFile(new URL('../integrations/guides/' + name, import.meta.url)));
  }
  files.set(plugin + 'docs/harness-catalog.json', json(catalogForDistribution(false)));
  files.set(plugin + 'harness-connect.mjs', bytes(installer));
  for (const [name, content] of Object.entries(kit)) {
    if (!/^[a-zA-Z0-9_.\/-]+$/.test(name) || name.startsWith('/') || name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('不安全的 kit 路径：' + name);
    }
    files.set(plugin + 'runtime/' + name, bytes(content));
  }
  files.set('.agents/plugins/marketplace.json', json({
    name: 'idealoom-local', interface: { displayName: 'IdeaLoom Local' }, plugins: [{
      name: 'idealoom', source: { source: 'local', path: './plugins/idealoom' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity',
    }],
  }));
  files.set('README.md', Buffer.from('IdeaLoom local Codex marketplace. Read plugins/idealoom/README.md before user-controlled registration/installation. Extract first; this tar.gz is not a public-directory upload package. See plugins/idealoom/docs/harness-verification.txt for the macOS desktop and bundled CLI test results and limitations.\n'));
  return { files, archive: archiveFiles(files), archiveName: 'idealoom-codex-plugin.tar.gz' };
}
