import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runtimeOptions } from '../integrations/dsh-native/runtime-options.js';

const plugin = fileURLToPath(new URL('../integrations/dsh-native/', import.meta.url));
const manifest = JSON.parse(readFileSync(join(plugin, 'package.json'), 'utf8'));
const distribution = JSON.parse(readFileSync(join(plugin, 'distribution.json'), 'utf8'));

test('DSH distribution has one explicit package identity and complete portable resources', () => {
  assert.equal(manifest.name, '@local/idealoom-dsh-native');
  assert.equal(manifest.engines.dsh, '0.2.2-rc.5 || 0.3.0-rc.1 || 0.3.0-rc.2');
  assert.equal(distribution.harness, 'deepseek-harness');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.scripts, undefined, 'installing the bundle needs no lifecycle scripts');
  assert.equal(manifest.dependencies, undefined, 'runtime must be self-contained');
  for (const name of distribution.requiredFiles) {
    if (!distribution.generated.some(file => file.target === name)) assert.ok(existsSync(join(plugin, name)), name);
  }
  assert.deepEqual(distribution.generated, [
    { source: 'dist/harness-connect.mjs', target: 'runtime/harness-connect.mjs' },
    { source: 'public/snapshot.js', target: 'snapshot.js' },
  ]);
  const source = readFileSync(join(plugin, 'index.js'), 'utf8');
  assert.doesNotMatch(source, /\/opt\/homebrew|\/Users\/|\/Applications\//);
  assert.match(source, /spawn\(runtime\.executable/);
  assert.match(source, /env: runtime\.env/);
  assert.match(source, /const privateDir = runtime\.privateDir/);
});

test('DSH guide points to the existing version-gated bundle and preserves verification boundaries', () => {
  const guide = readFileSync(new URL('../integrations/guides/harness-deepseek.txt', import.meta.url), 'utf8');
  for (const fact of [manifest.name, manifest.engines.dsh, distribution.harness,
    distribution.artifact, 'SHA256SUMS', 'config 就是 {}', 'ELECTRON_RUN_AS_NODE=1',
    'dsh plugin --profile', '真实新会话验证', '保留已存主题', '不扫描历史会话',
    '没有原子 generation token', '不会卸载宿主代码']) assert.ok(guide.includes(fact), fact);
  assert.doesNotMatch(guide, /所有版本已(?:实机)?验证|npm install -g/);
});

test('Host Node and Desktop Electron use their own executable and private directory', () => {
  const env = { IDEALOOM_PRIVATE_DIR: './isolated-private', IDEALOOM_DATA_DIR: '/test/data' };
  const node = runtimeOptions({ execPath: '/portable/node', env, versions: { node: '24.9.0' } }, '/test/home');
  assert.equal(node.executable, '/portable/node');
  assert.equal(node.privateDir, resolve('./isolated-private'));
  assert.equal(node.env.IDEALOOM_DATA_DIR, '/test/data');
  assert.equal(node.env.IDEALOOM_NO_OPEN, '1');
  assert.equal(node.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(env.IDEALOOM_NO_OPEN, undefined, 'do not mutate Host environment');
  const desktop = runtimeOptions({ execPath: '/portable/Electron', env: {}, versions: { electron: '44.7.0' } }, '/test/home');
  assert.equal(desktop.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(desktop.privateDir, resolve('/test/home/.idealoom'));
});

test('actual npm pack relocates and loads without a repository or machine-specific Node', { skip: process.platform === 'win32' }, t => {
  const folder = mkdtempSync(join(tmpdir(), 'idealoom-dsh-distribution-'));
  // Only delete the exact temporary directory created above, never a project/profile path.
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const source = join(folder, 'source');
  for (const name of ['src','public','resources','integrations','scripts','package.json']) {
    cpSync(new URL('../' + name, import.meta.url), join(source, name), { recursive: true });
  }
  const built = spawnSync(process.execPath, ['scripts/build-adapters.js'], {cwd: source, encoding:'utf8'});
  assert.equal(built.status, 0, built.stderr);
  const staging = join(source, 'integrations/dsh-native');
  for (const {source: input, target} of distribution.generated) cpSync(join(source, input), join(staging, target));
  const packed = spawnSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', folder], {
    cwd: staging, encoding: 'utf8', env: { ...process.env, npm_config_cache: join(folder, 'npm-cache') },
  });
  assert.equal(packed.status, 0, packed.stderr);
  const [pack] = JSON.parse(packed.stdout);
  const names = pack.files.map(file => file.path);
  for (const name of distribution.requiredFiles) assert.ok(names.includes(name), `packed file missing: ${name}`);
  assert.ok(!names.some(name => name.endsWith('.test.js')), 'do not ship test fixtures');
  const moved = join(folder, 'unrelated directory');
  mkdirSync(moved);
  const unpack = spawnSync('tar', ['-xzf', join(folder, pack.filename), '-C', moved], { encoding: 'utf8' });
  assert.equal(unpack.status, 0, unpack.stderr);
  const installed = join(moved, 'package');
  const privateDir = join(folder, 'private');
  const env = { ...process.env, IDEALOOM_PRIVATE_DIR: privateDir,
    IDEALOOM_DATA_DIR: join(folder, 'data'), IDEALOOM_NO_OPEN: '1' };
  const entry = pathToFileURL(join(installed, 'index.js')).href;
  // Stub lifecycle only: no events, no model, no publish, no real DSH/profile.
  const load = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { apply, inject } from ${JSON.stringify(entry)};
    let cleanup;
    apply({ on() {}, effect(callback) { cleanup = callback(); } });
    if (!inject.includes('agents')) throw Error('missing native dependency');
    await cleanup();
  `], { cwd: moved, env, encoding: 'utf8' });
  assert.equal(load.status, 0, load.stderr);
  assert.equal(JSON.parse(readFileSync(join(privateDir, 'dsh-native-status.json'), 'utf8')).stage, 'stopped');
  const read = spawnSync(process.execPath, [join(installed, 'runtime/harness-connect.mjs'), 'read', distribution.harness], {
    cwd: moved, env, encoding: 'utf8', timeout: 20000,
  });
  // A fresh isolated store must reject read, not manufacture a connected receipt.
  assert.equal(read.status, 1, read.stderr);
  assert.match(read.stderr, /请先全局接入此 Harness/);
  assert.ok(existsSync(join(privateDir, 'capture.sqlite')), 'bundled storage runtime executed');
});
