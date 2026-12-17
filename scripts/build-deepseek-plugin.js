import { chmod, cp, mkdir, readdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {unpackRegularFiles} from './package-files.mjs';
export {unpackRegularFiles};

export async function buildDeepseekPlugin({ installer, snapshot }) {
  const source = new URL('../integrations/dsh-native/', import.meta.url);
  const distribution = JSON.parse(await readFile(new URL('distribution.json', source), 'utf8'));
  const generated = new Map([['dist/harness-connect.mjs', installer], ['public/snapshot.js', snapshot]]);
  const temporary = await mkdtemp(join(tmpdir(), 'idealoom-release-'));
  try {
    const staging = join(temporary, 'package');
    await cp(source, staging, { recursive: true });
    for (const { source: input, target } of distribution.generated) {
      if (!generated.has(input) || !/^[a-zA-Z0-9_.\/-]+$/.test(target) || target.split('/').some(part => part === '..' || !part)) {
        throw new Error('Unexpected DeepSeek generated mapping');
      }
      await mkdir(dirname(join(staging, target)), { recursive: true });
      await writeFile(join(staging, target), generated.get(input));
    }
    // npm pack retains mode bits. Normalize only regular files in the private
    // staging copy so checkout permissions and umask cannot change release hashes.
    for (const entry of await readdir(staging, { recursive: true, withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Unexpected symlink in DeepSeek staging');
      if (entry.isFile()) await chmod(join(entry.parentPath, entry.name), 0o644);
    }
    const packed = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', temporary],
      { cwd: staging, encoding: 'utf8', maxBuffer: 4_000_000 }));
    const filename = packed[0]?.filename;
    if (!filename || basename(filename) !== filename) throw new Error('Unexpected npm archive name');
    const archive = await readFile(join(temporary, filename));
    const files = unpackRegularFiles(archive);
    for (const name of distribution.requiredFiles) {
      if (!files.has('package/' + name)) throw new Error('Incomplete DeepSeek bundle: ' + name);
    }
    for (const { source: input, target } of distribution.generated) {
      if (!files.get('package/' + target)?.equals(Buffer.from(generated.get(input)))) throw new Error('Stale DeepSeek generated runtime: ' + target);
    }
    return { archive, archiveName: distribution.artifact };
  } finally {
    // Verify both the real parent and the mkdtemp prefix before recursive cleanup.
    if (await realpath(dirname(temporary)) !== await realpath(tmpdir()) || !basename(temporary).startsWith('idealoom-release-')) {
      throw new Error('Unsafe release staging cleanup target');
    }
    await rm(temporary, { recursive: true, force: true });
  }
}
