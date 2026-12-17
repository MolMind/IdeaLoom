import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { harnessCatalog, catalogForDistribution, findHarnessGuide } from '../resources/harness-catalog.js';
import { unpackRegularFiles } from '../scripts/build-deepseek-plugin.js';
import { startViewer } from '../src/loom-viewer-server.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const asJSON = bytes => JSON.parse(bytes.toString());

// This suite validates release structure and HTTP delivery only. It never installs
// a plugin, accesses a real profile, publishes a graph, or proves a native turn.
test('catalog matches only declared exact host identities, never model names or prose', () => {
  for (const entry of harnessCatalog.adapters) {
    for (const identity of [entry.id, entry.name, ...entry.aliases]) {
      assert.equal(findHarnessGuide(identity), entry, identity);
      assert.equal(findHarnessGuide(`  ${identity.toUpperCase()}  `), entry, identity);
    }
    assert.equal(findHarnessGuide(`please use ${entry.name}`), null);
    assert.equal(findHarnessGuide(`${entry.name} model`), null);
  }
  for (const identity of [undefined, null, '', 'DeepSeek', 'deepseek-chat', 'DeepSeek V3',
    'DeepSeek R1', 'gpt-5', 'OpenAI', 'I use DSH', 'Codex-compatible', 'DSH 0.2.2-rc.5']) {
    assert.equal(findHarnessGuide(identity), null, String(identity));
  }
});

test('availability and evidence levels do not silently promote either adapter to verified', () => {
  const release = catalogForDistribution(true);
  const lean = catalogForDistribution(false);
  assert.equal(release.distribution.downloadsAvailable, true);
  assert.equal(lean.distribution.downloadsAvailable, false);
  assert.deepEqual(lean.adapters, release.adapters);
  const deepseek = findHarnessGuide('DSH');
  const codex = findHarnessGuide('Codex');
  assert.equal(deepseek.status, 'available');
  assert.equal(deepseek.verification.level, 'user-reported');
  assert.equal(codex.status, 'preview');
  assert.equal(codex.requiresPreviewConsent, true);
  assert.equal(codex.verification.level, 'local-e2e');
  assert.match(codex.verification.scope, /macOS.*桌面端.*CLI/);
  assert.match(codex.verification.pending, /工具代建首轮.*未验证/);
  for (const entry of release.adapters) {
    assert.notEqual(entry.status, 'verified');
    assert.notEqual(entry.verification.level, 'verified');
    assert.ok(entry.verification.pending.trim(), `${entry.id}: retain explicit pending checks`);
  }
});

test('isolated release delivers indexed guides, current self-contained archives and exact HTTP bytes', { timeout: 120000 }, async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'idealoom-catalog-release-'));
  // The cleanup target is the exact mkdtemp result, never a profile/project path.
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const checkout = join(temporary, 'isolated checkout');
  await mkdir(checkout);
  for (const name of ['public', 'resources', 'src', 'scripts', 'integrations', 'package.json']) {
    await cp(join(root, name), join(checkout, name), { recursive: true });
  }
  const build = spawnSync(process.execPath, ['scripts/build-adapters.js'], {
    cwd: checkout, encoding: 'utf8', timeout: 90000, maxBuffer: 8_000_000,
    env: { ...process.env, npm_config_cache: join(temporary, 'npm-cache') },
  });
  assert.equal(build.status, 0, build.stderr || build.error?.message);
  const web = join(checkout, 'dist');
  const readAsset = name => readFile(join(web, name));
  const index = asJSON(await readAsset('harness-catalog.json'));
  const installer = await readAsset('harness-connect.mjs');
  const embedded = /^const files = (.+);$/m.exec(installer.toString());
  assert.ok(embedded, 'installer contains an inspectable JSON kit, not an external checkout reference');
  const kit = JSON.parse(embedded[1]);

  await t.test('JSON index and every release checksum agree with actual bytes', async () => {
    assert.deepEqual(index, catalogForDistribution(true));
    for (const entry of index.adapters) {
      assert.deepEqual(await readAsset(entry.guide), await readFile(join(checkout, 'integrations/guides', entry.guide)));
      assert.ok((await readAsset(entry.artifact)).length > 0);
      assert.notEqual(entry.verification.level, 'verified');
    }
    assert.deepEqual(await readAsset(index.verificationGuide), await readFile(join(checkout, 'integrations/guides', index.verificationGuide)));
    const records = (await readAsset('SHA256SUMS')).toString().trim().split('\n');
    const names = new Set();
    for (const record of records) {
      const match = /^([a-f0-9]{64})  ((?:en\/)?[a-zA-Z0-9.-]+)$/.exec(record);
      assert.ok(match, `invalid checksum line: ${record}`);
      assert.ok(!names.has(match[2]), `duplicate checksum: ${match[2]}`);
      names.add(match[2]);
      assert.equal(sha256(await readAsset(match[2])), match[1], match[2]);
    }
    for (const name of ['harness-catalog.json', 'harness-catalog.js', 'harness-connect.mjs',
      'harness-quick-start.txt', index.verificationGuide,
      ...index.adapters.flatMap(entry => [entry.guide, entry.artifact])]) {
      assert.ok(names.has(name), `missing integrity entry: ${name}`);
    }
    assert.ok(names.size > 20, 'check the whole asset release, not just archive digests');
  });

  await t.test('DSH tarball contains the newest installer and matching graph schema', async () => {
    const entry = index.adapters.find(entry => entry.id === 'deepseek-harness');
    const packed = unpackRegularFiles(await readAsset(entry.artifact));
    const manifest = asJSON(packed.get('package/package.json'));
    const distribution = asJSON(packed.get('package/distribution.json'));
    assert.equal(manifest.name, entry.packageName);
    assert.equal(manifest.version, entry.packageVersion);
    assert.equal(manifest.engines.dsh, entry.compatibility.dsh);
    for (const name of distribution.requiredFiles) assert.ok(packed.has('package/' + name), name);
    assert.deepEqual(packed.get('package/runtime/harness-connect.mjs'), installer);
    assert.deepEqual(packed.get('package/snapshot.js'), await readFile(join(checkout, 'public/snapshot.js')));
    assert.equal(manifest.scripts, undefined);
  });

  await t.test('Claude Code ships settings-hook entry points and the shared retention runtime', async () => {
    const entry = index.adapters.find(entry => entry.id === 'claude-code');
    const packed = unpackRegularFiles(await readAsset(entry.artifact));
    const manifest = asJSON(packed.get('package/package.json'));
    assert.equal(manifest.name, entry.packageName);
    assert.equal(manifest.version, entry.packageVersion);
    assert.equal(manifest.scripts, undefined);
    assert.deepEqual(packed.get('package/harness-connect.mjs'), installer);
    assert.equal(entry.delivery, 'settings-hooks');
    const plugin = asJSON(packed.get('package/integrations/claude-code/plugin.json'));
    assert.equal(plugin.name, 'idealoom');
    assert.equal(plugin.version, entry.packageVersion);
    for (const path of ['integrations/claude-code/plugin.js', 'integrations/claude-code/capture.js',
      'integrations/claude-code/runtime.js', 'integrations/dsh-native/planner.js',
      'src/viewer-capture.js', 'src/viewer-capture-store.js']) {
      assert.deepEqual(packed.get('package/' + path), await readFile(join(checkout, path)));
    }
    assert.deepEqual(packed.get('package/web/' + entry.guide), await readAsset(entry.guide));
    assert.deepEqual(packed.get('package/web/claude-code.svg'), await readAsset('claude-code.svg'));
  });

  await t.test('Grok Build ships its own entry points and the shared retention and viewer runtime', async () => {
    const entry = index.adapters.find(entry => entry.id === 'grok-build');
    const packed = unpackRegularFiles(await readAsset(entry.artifact));
    const manifest = asJSON(packed.get('package/package.json'));
    assert.equal(manifest.name,entry.packageName);
    assert.equal(manifest.version,entry.packageVersion);
    assert.equal(manifest.scripts,undefined);
    assert.deepEqual(packed.get('package/harness-connect.mjs'),installer);
    assert.equal(entry.delivery,'local-plugin');
    const plugin = asJSON(packed.get('package/integrations/grok-build/plugin.json'));
    assert.equal(plugin.name,'idealoom');
    assert.equal(plugin.version,entry.packageVersion);
    for (const path of ['integrations/grok-build/plugin.js','integrations/grok-build/capture.js','integrations/grok-build/runtime.js',
      'integrations/dsh-native/planner.js','src/viewer-capture.js','src/viewer-capture-store.js']) {
      assert.deepEqual(packed.get('package/'+path),await readFile(join(checkout,path)));
    }
    assert.deepEqual(packed.get('package/web/'+entry.guide),await readAsset(entry.guide));
    assert.deepEqual(packed.get('package/web/grok-build.svg'),await readAsset('grok-build.svg'));
  });

  await t.test('Codex tarball includes every kit module and resolves local runtime references', async () => {
    const entry = index.adapters.find(entry => entry.id === 'codex');
    const packed = unpackRegularFiles(await readAsset(entry.artifact));
    const prefix = 'plugins/idealoom/';
    assert.equal(asJSON(packed.get(prefix + 'plugin.json')).version, entry.packageVersion);
    assert.ok(packed.has('.agents/plugins/marketplace.json'));
    assert.ok(packed.has(prefix + 'hooks/hooks.json'));
    assert.ok(packed.has(prefix + 'skills/setup/SKILL.md'));
    assert.match(packed.get(prefix + 'skills/recall/SKILL.md').toString(), /recall codex -/);
    assert.ok(packed.has(prefix + 'runtime/src/recall.js'));
    assert.ok(packed.has(prefix + 'runtime/scripts/recall-access.js'));
    assert.deepEqual(packed.get(prefix + 'harness-connect.mjs'), installer);
    for (const [name, content] of Object.entries(kit)) {
      assert.deepEqual(packed.get(prefix + 'runtime/' + name), Buffer.from(content), name);
    }
    let references = 0;
    for (const [name, content] of packed) {
      if (!/\.(?:mjs|js)$/.test(name) || name.endsWith('/harness-connect.mjs')) continue;
      for (const match of content.toString().matchAll(/\b(?:from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)) {
        const target = posix.normalize(posix.join(posix.dirname(name), match[1]));
        assert.ok(packed.has(target), `${name} references absent ${target}`);
        references++;
      }
    }
    assert.ok(references >= 15, 'inspect actual relative module dependencies, not just manifests');
  });

  await t.test('embedded runtime explicitly advertises lean downloads and embeds no archive bytes', async () => {
    assert.equal(asJSON(Buffer.from(kit['web/harness-catalog.json'])).distribution.downloadsAvailable, false);
    const leanModule = kit['web/harness-catalog.js'];
    assert.match(leanModule, /export const downloadsAvailable = false;/);
    const loaded = await import('data:text/javascript;base64,' + Buffer.from(leanModule).toString('base64'));
    assert.equal(loaded.catalogForDistribution().distribution.downloadsAvailable, false);
    assert.deepEqual(loaded.harnessCatalog.adapters, index.adapters);
    for (const name of Object.keys(kit)) {
      assert.doesNotMatch(name, /\.(?:tgz|tar\.gz)$/);
      assert.notEqual(name, 'web/SHA256SUMS');
    }
    const serialized = JSON.stringify(kit);
    for (const entry of index.adapters) {
      const archive = await readAsset(entry.artifact);
      assert.ok(!serialized.includes(archive.toString('base64')), 'no base64 archive embedded in kit');
    }
  });

  await t.test('temporary loopback viewer serves GET/HEAD with exact MIME and rejects private/archive paths', async t => {
    // Deliberately place forbidden files on disk so a 404 proves routing policy,
    // rather than accidentally proving only that the target does not exist.
    await mkdir(join(web, 'private'));
    await writeFile(join(web, 'unlisted.tgz'), 'forbidden archive');
    await writeFile(join(web, 'other.tar.gz'), 'forbidden archive');
    await writeFile(join(web, 'private/capture.sqlite'), 'private database');
    await writeFile(join(web, 'capture.sqlite'), 'private database');
    await writeFile(join(web, '.env'), 'private configuration');
    const server = startViewer({ port: 0, directory: join(temporary, 'display'), web,
      database: join(temporary, 'private/capture.sqlite') });
    t.after(() => new Promise((resolve, reject) => {
      server.closeAllConnections();
      server.close(error => error ? reject(error) : resolve());
    }));
    if (!server.listening) await once(server, 'listening');
    const origin = `http://127.0.0.1:${server.address().port}`;
    const resources = [['harness-catalog.json', 'application/json; charset=utf-8'],
      ['SHA256SUMS', 'text/plain; charset=utf-8'],
      ...index.adapters.map(entry => [entry.artifact, 'application/gzip'])];
    for (const [name, mime] of resources) {
      const response = await fetch(`${origin}/${name}`);
      assert.equal(response.status, 200, name);
      assert.equal(response.headers.get('content-type'), mime, name);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readAsset(name), name);
      const head = await fetch(`${origin}/${name}`, { method: 'HEAD' });
      assert.equal(head.status, 200, name);
      assert.equal(head.headers.get('content-type'), mime);
      assert.equal((await head.arrayBuffer()).byteLength, 0);
      if (mime === 'application/gzip') {
        assert.equal(head.headers.get('content-disposition'), `attachment; filename="${name}"`);
      }
    }
    for (const path of ['/unlisted.tgz', '/other.tar.gz', '/private/capture.sqlite',
      '/capture.sqlite', '/.env', '/%2e%2e/private/capture.sqlite', '/private%2fcapture.sqlite']) {
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(origin + path, { method });
        assert.equal(response.status, 404, `${method} ${path}`);
        assert.equal((await response.arrayBuffer()).byteLength, 0);
      }
    }
  });
});
