import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { archiveFiles, buildCodexPlugin } from './build-codex-plugin.js';
import { buildDeepseekPlugin } from './build-deepseek-plugin.js';
import { catalogForDistribution, harnessCatalog } from '../resources/harness-catalog.js';

import { join } from 'node:path';

const output = new URL('../dist/', import.meta.url);
const resources = new URL('../resources/', import.meta.url);
const assets = [];
for (const name of ['codex.svg', 'claude-code.svg', 'deepseek.svg', 'grok-build.svg', 'harness-catalog.js']) {
  assets.push([name, await readFile(new URL(name, resources))]);
}
for (const lang of ['', 'en/']) {
  for (const file of ['harness-quick-start.txt', ...harnessCatalog.adapters.map(entry => entry.guide),
    'harness-verification.txt', 'harness-native-protocol.txt']) {
    const name = lang + file;
    assets.push([name, await readFile(new URL('../integrations/guides/' + name, import.meta.url))]);
  }
}
assets.push(['harness-catalog.json', JSON.stringify(catalogForDistribution(true), null, 2) + '\n']);

const kitNames = ['scripts/recall-access.js', 'src/viewer-capture.js', 'src/viewer-capture-store.js', 'src/viewer-plan.js', 'integrations/dsh-native/desktop-core.js', 'integrations/dsh-native/planner.js', 'integrations/dsh-native/snapshot.js',
  'src/codex-hooks.js', 'src/codex-runtime.js', 'src/codex-plugin-state.js', 'src/codex-plugin-runtime.js',
  'src/recall.js', 'src/harness-connect.js', 'src/viewer-device.js', 'src/loom-viewer-server.js', 'src/loom-viewer-launch.js', 'public/snapshot.js'];
const kit = Object.fromEntries(await Promise.all(kitNames.map(async name =>
  [name, await readFile(new URL('../' + name, import.meta.url), 'utf8')])));
kit['package.json'] = JSON.stringify({ type: 'module' });
for (const [name, content] of assets) kit['web/' + name] = content.toString('utf8');
// Connect still probes the loopback service on port 4185. A standalone
// native build needs no website checkout. A distribution can additionally
// include the legacy offline canvas from an explicitly supplied Web build.
kit['web/index.html'] = '<!doctype html><meta charset="utf-8"><title>IdeaLoom</title>' +
  '<h1>IdeaLoom</h1><p>Open IdeaLoom on your Mac to view your topics.</p>' +
  '<p>打开 Mac 上的 IdeaLoom 查看主题。</p><a href="https://molmind.cn/ideaLoom/docs">Docs</a>';
if (process.env.IDEALOOM_VIEWER_DIR) {
  const dir = process.env.IDEALOOM_VIEWER_DIR;
  const manifest = await readFile(join(dir, 'SHA256SUMS'), 'utf8');
  for (const line of manifest.trim().split('\n')) {
    const [digest, file] = line.split('  ');
    if (!/^[a-z0-9-]+\.(js|css|html|svg)$/.test(file)) continue;
    const contents = await readFile(join(dir, file));
    if (createHash('sha256').update(contents).digest('hex') !== digest) throw Error('Invalid viewer asset: ' + file);
    kit['web/' + file] = contents.toString('utf8').replaceAll('./IdeaLoom-macOS-preview.zip',
      'https://molmind.cn/ideaLoom/IdeaLoom-macOS-preview.zip');
  }
  if (!kit['web/viewer.js'] || !kit['web/index.html'].includes('./viewer.js')) throw Error('Expected the local viewer build');
}
kit['web/harness-catalog.json'] = JSON.stringify(catalogForDistribution(false), null, 2) + '\n';
kit['web/harness-catalog.js'] = kit['web/harness-catalog.js'].replace('export const downloadsAvailable = true;', 'export const downloadsAvailable = false;');
const kitVersion = createHash('sha256').update(JSON.stringify(kit)).digest('hex').slice(0, 16);
const installer = (await readFile(new URL('codex-connect.js', import.meta.url), 'utf8'))
  .replace('/* KIT_FILES */ {}', () => JSON.stringify(kit))
  .replace("/* KIT_VERSION */ 'dev'", JSON.stringify(kitVersion));
assets.push(['harness-connect.mjs', installer]);

// Build all archives from the same reviewed runtime, never old source snapshots.
const codex = await buildCodexPlugin({ kit, installer, version: harnessCatalog.adapters.find(entry => entry.id === 'codex').packageVersion });
const deepseek = await buildDeepseekPlugin({ installer, snapshot: await readFile(new URL('../public/snapshot.js', import.meta.url)) });
assets.push([codex.archiveName, codex.archive], [deepseek.archiveName, deepseek.archive]);
const claude = harnessCatalog.adapters.find(entry => entry.id === 'claude-code');
const claudeFiles = new Map(Object.entries(kit).map(([name, content]) => ['package/' + name, Buffer.from(content)]));
const claudeSource = new URL('../integrations/claude-code/', import.meta.url);
const claudeManifest = await readFile(new URL('package.json', claudeSource));
const claudePkg = JSON.parse(claudeManifest);
const claudePlugin = JSON.parse(await readFile(new URL('plugin.json', claudeSource)));
if (claudePlugin.name !== 'idealoom' || claudePlugin.version !== claudePkg.version
  || claudePkg.name !== claude.packageName || claudePkg.version !== claude.packageVersion) {
  throw new Error('Claude Code 包与索引不匹配。');
}
claudeFiles.set('package/package.json', claudeManifest);
claudeFiles.set('package/harness-connect.mjs', Buffer.from(installer));
for (const file of ['capture.js', 'runtime.js', 'plugin.js', 'plugin.json']) {
  claudeFiles.set('package/integrations/claude-code/' + file, await readFile(new URL(file, claudeSource)));
}
assets.push([claude.artifact, archiveFiles(claudeFiles)]);
const grok = harnessCatalog.adapters.find(entry => entry.id === 'grok-build');
const grokFiles = new Map(Object.entries(kit).map(([name, content]) => ['package/' + name, Buffer.from(content)]));
const grokSource = new URL('../integrations/grok-build/', import.meta.url);
const manifest = await readFile(new URL('package.json', grokSource));
const { name, version: adapterVersion } = JSON.parse(manifest);
const plugin = JSON.parse(await readFile(new URL('plugin.json', grokSource)));
if (plugin.name !== 'idealoom' || plugin.version !== adapterVersion || name !== grok.packageName || adapterVersion !== grok.packageVersion) throw new Error('Grok Build 包与索引不匹配。');
grokFiles.set('package/package.json', manifest);
grokFiles.set('package/harness-connect.mjs', Buffer.from(installer));
for (const file of ['capture.js', 'runtime.js', 'plugin.js', 'plugin.json']) {
  grokFiles.set('package/integrations/grok-build/' + file, await readFile(new URL(file, grokSource)));
}
assets.push([grok.artifact, archiveFiles(grokFiles)]);
const checksums = assets.map(([name, content]) => `${createHash('sha256').update(content).digest('hex')}  ${name}`).join('\n') + '\n';
assets.push(['SHA256SUMS', checksums]);

await mkdir(new URL('en/', output), { recursive: true });
await Promise.all(assets.map(([name, content]) => writeFile(new URL(name, output), content)));
console.log('Built ' + harnessCatalog.adapters.length + ' local adapters in dist/');
