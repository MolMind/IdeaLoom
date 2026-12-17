import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

const files = /* KIT_FILES */ {};
const version = /* KIT_VERSION */ 'dev';
const args = process.argv.slice(2);
const access = args[0] === 'recall-access';
const codex = ['enable', 'disable'].includes(args[0]);
const harness = ['recall', 'attach', 'read', 'context', 'publish', 'detach', 'usage'].includes(args[0]);
if (Number(process.versions.node.split('.')[0]) < 24 || (!codex && !harness && !access) || (codex && args.length > 2)) {
  console.error('需要 Node.js 24 或更新版本。用法：enable|disable，或 recall|attach|read|publish|detach <Harness> [主题 ID 或发布文件]');
  process.exit(1);
}
const privateDir = resolve(process.env.IDEALOOM_PRIVATE_DIR ?? join(homedir(), '.idealoom'));
const directory = join(privateDir, 'runtime', version);
const web = join(privateDir, 'viewer-web');
const launch = args[0] === 'enable' && args.length === 1 || args[0] === 'attach' && args.length === 2;

function store(target, source) {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = target + '-' + randomUUID();
  try {
    writeFileSync(temporary, source, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}
for (const [name, source] of Object.entries(files)) {
  if (name.startsWith('web/')) {
    if (launch) store(join(web, name.slice(4)), source);
  } else {
    const target = join(directory, name);
    if (!existsSync(target)) store(target, source);
  }
}
if (launch) store(join(web, 'harness-connect.mjs'), readFileSync(process.argv[1]));
const entry = access ? 'scripts/recall-access.js' : codex ? 'src/viewer-capture.js' : 'src/harness-connect.js';
const child = spawnSync(process.execPath, [join(directory, entry), ...(access ? args.slice(1) : args)], { stdio: 'inherit' });
if (child.error) console.error(child.error.message);
process.exitCode = child.status ?? 1;
