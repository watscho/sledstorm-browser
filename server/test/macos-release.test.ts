import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { run } from '../scripts/lib.mjs';
import { checkFiles, checkZipNames, packZip } from '../scripts/macos-release.mjs';
import { checkNativePatches } from '../scripts/stage-resources.mjs';

test('release staging accepts current native sources and rejects stale or incomplete builds', async () => {
  const patches: Record<string, string> = {};
  for (const file of ['tools/prepare-emulator-native.py', 'research/emulator/sled-enhanced.c',
    'research/emulator/sled-view.c', 'research/emulator/sled-view.h']) {
    const bytes = await readFile(new URL('../../' + file, import.meta.url));
    patches[file] = createHash('sha256').update(bytes).digest('hex');
  }
  await checkNativePatches({ patches });
  const view = 'research/emulator/sled-view.c';
  patches[view] = '0'.repeat(64);
  await assert.rejects(checkNativePatches({ patches }), /sled-view\.c.*rebuild/i);
  delete patches[view];
  await assert.rejects(checkNativePatches({ patches }), /rebuild/i);
  await assert.rejects(checkNativePatches({}), /rebuild/i);
});

test('RELEASE-01 requires the expected manifest and notices as regular files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sled-release-test-'));
  try {
    const files = ['runtime-manifest.json', 'licenses/upstream.txt'];
    const notice = join(root, 'licenses', 'upstream.txt');
    await mkdir(join(root, 'licenses'));
    await writeFile(join(root, 'runtime-manifest.json'), '{}');
    await assert.rejects(checkFiles(root, files), /RELEASE-01.*inventory/);
    await symlink('../runtime-manifest.json', notice);
    await assert.rejects(checkFiles(root, files), /RELEASE-01.*regular file/);
    await rm(notice);
    await writeFile(notice, 'synthetic license');
    await checkFiles(root, files);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('RELEASE-01 rejects disc, save, credential and unexpected folder entries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sled-release-test-'));
  try {
    const expected = ['app.js'];
    await writeFile(join(root, 'app.js'), 'synthetic asset');
    for (const name of ['disc.bin', 'profile.sledsave', '.env']) {
      await writeFile(join(root, name), 'synthetic excluded file');
      await assert.rejects(checkFiles(root, expected), /RELEASE-01.*inventory/);
      await rm(join(root, name));
    }
    await mkdir(join(root, 'cache'));
    await assert.rejects(checkFiles(root, expected), /RELEASE-01.*inventory/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('RELEASE-01 packs a ZIP without macOS attribute files and refuses one that has them', { skip: process.platform !== 'darwin' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'sled-release-zip-'));
  try {
    const app = join(root, 'Sled Test.app');
    await mkdir(join(app, 'Contents'), { recursive: true });
    await writeFile(join(app, 'Contents', 'server'), 'test');
    // Newer macOS versions mark each new file by themselves. The mark set here makes the test the same on all of them.
    for (const path of [app, join(app, 'Contents', 'server')]) await run('/usr/bin/xattr', ['-w', 'sled.test', 'mark', path]);

    const marked = join(root, 'marked.zip');
    await run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, marked]);
    await assert.rejects(checkZipNames(marked), /RELEASE-01: the ZIP holds macOS attribute files/);

    const kept = join(root, 'kept.zip');
    await packZip(app, kept, { keepParent: true });
    assert.deepEqual((await run('/usr/bin/unzip', ['-Z1', kept])).split('\n').sort(),
      ['Sled Test.app/', 'Sled Test.app/Contents/', 'Sled Test.app/Contents/server']);

    const contents = join(root, 'contents.zip');
    await packZip(app, contents);
    assert.deepEqual((await run('/usr/bin/unzip', ['-Z1', contents])).split('\n').filter(name => !name.endsWith('/')), ['Contents/server']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
