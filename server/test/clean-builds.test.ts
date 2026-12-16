import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import * as release from '../scripts/macos-release.mjs';
import * as build from '../scripts/lib.mjs';
import { scratch } from './fixtures.ts';

const name = (version: string, suffix = 'macos-arm64.dmg') => `Sled-Storm-Server-${version}-${suffix}`;
const formats = ['macos-arm64.dmg', 'macos-arm64.zip', 'sea-macos-arm64.zip'];

async function setup(t: TestContext) {
  const root = await scratch(t, 'legacy packages');
  const directory = join(root, 'dist', 'macos');
  const bin = join(root, 'Trash');
  await mkdir(directory, { recursive: true });
  await mkdir(bin);
  const put = async (file: string, data = file) => writeFile(join(directory, file), data);
  const trash = async (paths: string[]) => {
    for (const path of paths) await rename(path, join(bin, basename(path)));
  };
  return { root, directory, bin, put, trash };
}

test('a checked DMG retires only older disk images, preserving other formats and special files', async t => {
  const { root, directory, bin, put, trash } = await setup(t);
  const current = name('1.10.0');
  const keep = [current, name('1.10.1'), name('2.0.0'), name('1.9.0', 'macos-arm64.zip'),
    name('1.8.0', 'macos-arm64-signed.zip'), name('1.7.0', 'macos-arm64-notarized.zip'),
    name('1.6.0', 'performance-macos-arm64.dmg'), 'notes.zip', 'game.bin', 'manual.sledsave'];
  for (const file of [...keep, name('1.9.0'), name('0.12.3')]) await put(file);
  const external = join(root, 'external');
  await writeFile(external, 'leave alone');
  await symlink(external, join(directory, name('1.8.0')));
  await mkdir(join(directory, name('1.7.0')));
  await release.retireOlderArchives(directory, [current], trash);
  assert.deepEqual((await readdir(bin)).sort(), [name('0.12.3'), name('1.9.0')]);
  assert.deepEqual((await readdir(directory)).sort(), [...keep, name('1.8.0'), name('1.7.0')].sort());
  assert.equal(await readFile(external, 'utf8'), 'leave alone');
});

test('a release retires old DMG, app and SEA archives but leaves the preview signing input', async t => {
  const { directory, bin, put, trash } = await setup(t);
  const current = formats.map(suffix => name('2.1.0', suffix));
  const old = formats.map(suffix => name('1.9.9', suffix));
  const preview = name('1.9.9', 'macos-arm64-preview.zip');
  for (const file of [...current, ...old, preview]) await put(file);
  await put('SHA256SUMS.txt', current.map(file => `${'a'.repeat(64)}  ${file}\n`).join(''));
  await release.retireOlderArchives(directory, current, trash);
  await release.retireOlderArchives(directory, current, trash);
  assert.deepEqual((await readdir(bin)).sort(), old.sort());
  assert.deepEqual((await readdir(directory)).sort(), [...current, preview, 'SHA256SUMS.txt'].sort());
});

test('partial builds retain archives referenced by a full release and preview ZIPs rotate separately', async t => {
  const { directory, bin, put, trash } = await setup(t);
  const protectedImage = name('1.2.0');
  const preview = 'macos-arm64-preview.zip';
  const current = name('1.3.0', preview);
  const old = name('1.2.0', preview);
  for (const file of [name('1.3.0'), protectedImage, old, current]) await put(file);
  await put('SHA256SUMS.txt', `${'a'.repeat(64)}  ${protectedImage}\n`);
  await release.retireOlderArchives(directory, [name('1.3.0')], trash);
  await release.retireOlderArchives(directory, [current], trash);
  assert.deepEqual(await readdir(bin), [old]);
  assert.equal(await readFile(join(directory, protectedImage), 'utf8'), protectedImage);
});

test('a missing or linked replacement or linked output directory cannot trigger cleanup', async t => {
  const { root, directory, bin, put, trash } = await setup(t);
  const old = name('1.2.0');
  const next = name('1.3.0');
  await put(old);
  await put(next);
  await assert.rejects(release.retireOlderArchives(directory, [next, name('1.3.0', 'macos-arm64.zip')], trash));
  await symlink(join(directory, next), join(directory, name('1.4.0')));
  await assert.rejects(release.retireOlderArchives(directory, [name('1.4.0')], trash));
  await symlink(directory, join(root, 'linked'));
  await assert.rejects(release.retireOlderArchives(join(root, 'linked'), [next], trash));
  assert.deepEqual(await readdir(bin), []);
  assert.equal(await readFile(join(directory, old), 'utf8'), old);
});

test('a standalone rebuild cannot invalidate the published DMG checksum', async t => {
  const { directory, put } = await setup(t);
  const image = name('1.2.0');
  assert.equal(await release.dmgName(directory, '1.2.0'), image);
  await put('SHA256SUMS.txt', `${'a'.repeat(64)}  ${image}\n`);
  assert.equal(await release.dmgName(directory, '1.2.0'), name('1.2.0', 'macos-arm64-preview.dmg'));
  assert.equal(await release.dmgName(directory, '1.3.0'), name('1.3.0'));
});

test('a later ordinary image also retires a standalone preview, without removing the pinned release', async t => {
  const { directory, bin, put, trash } = await setup(t);
  const published = name('1.2.0');
  const preview = name('1.2.0', 'macos-arm64-preview.dmg');
  const current = name('1.3.0');
  for (const file of [published, preview, current]) await put(file);
  await put('SHA256SUMS.txt', `${'a'.repeat(64)}  ${published}\n`);
  await release.retireOlderArchives(directory, [current], trash);
  assert.deepEqual(await readdir(bin), [preview]);
});

test('invalid checksums and a failed Trash operation leave older archives recoverable', async t => {
  const { directory, put, trash } = await setup(t);
  const old = name('1.2.0');
  const current = name('1.3.0');
  await put(old);
  await put(current);
  await put('SHA256SUMS.txt', 'incomplete');
  await assert.rejects(release.retireOlderArchives(directory, [current], trash), /checksum/);
  await put('SHA256SUMS.txt', `${'a'.repeat(64)}  ${current}\n`);
  await assert.rejects(release.retireOlderArchives(directory, [current], async () => {
    throw new Error('Trash unavailable');
  }), /Trash unavailable/);
  assert.equal(await readFile(join(directory, old), 'utf8'), old);
});

test('a build discards only its own scratch directory on both success and failure', async t => {
  const root = await scratch(t, 'isolated compiler');
  await writeFile(join(root, 'server.cjs'), 'standalone output');
  const result = await build.withBuildScratch(async (outer: string) => {
    await writeFile(join(outer, 'server.cjs'), 'bundle');
    await assert.rejects(build.withBuildScratch(async (inner: string) => {
      await writeFile(join(inner, 'partial'), 'error');
      throw new Error('test failure');
    }, root), /test failure/);
    assert.deepEqual((await readdir(root)).sort(), [basename(outer), 'server.cjs'].sort());
    return readFile(join(outer, 'server.cjs'), 'utf8');
  }, root);
  assert.equal(result, 'bundle');
  assert.deepEqual(await readdir(root), ['server.cjs']);
  assert.equal(await readFile(join(root, 'server.cjs'), 'utf8'), 'standalone output');
});

test('publication checks all destinations before replacing an archive or a checksum symlink', async t => {
  const { directory, put } = await setup(t);
  const staging = join(directory, 'release');
  await mkdir(staging);
  const image = name('1.4.0');
  const sums = 'SHA256SUMS.txt';
  await put(image, 'old');
  await symlink('external', join(directory, sums));
  await writeFile(join(staging, image), 'new');
  await writeFile(join(staging, sums), 'new sums');
  await assert.rejects(release.publishArchives(directory, staging, [image, sums]), /protected/);
  assert.equal(await readlink(join(directory, sums)), 'external');
  await put(image + '.sha256');
  await assert.rejects(release.publishArchives(directory, staging, [image]), /protected/);
  assert.equal(await readFile(join(directory, image), 'utf8'), 'old');
});

test('a failed second replacement rolls back the complete release and a retry installs the new one', async t => {
  const { directory, put } = await setup(t);
  const staging = join(directory, 'release');
  await mkdir(staging);
  const archives = formats.map(suffix => name('1.4.0', suffix));
  const sums = 'SHA256SUMS.txt';
  const names = [...archives, sums];
  const manifest = (prefix: string) => archives.map(file =>
    createHash('sha256').update(prefix + file).digest('hex') + '  ' + file + '\n').join('');
  for (const file of names) {
    await put(file, file === sums ? manifest('old') : 'old' + file);
    await writeFile(join(staging, file), file === sums ? manifest('new') : 'new' + file);
  }
  await assert.rejects(release.publishArchives(directory, staging, names, async (from, to) => {
    if (to === join(directory, archives[1]!)) throw new Error('injected move failure');
    await rename(from, to);
  }), /injected move failure/);
  for (const file of names) {
    assert.equal(await readFile(join(directory, file), 'utf8'), file === sums ? manifest('old') : 'old' + file);
  }
  await release.publishArchives(directory, staging, names);
  for (const file of names) {
    assert.equal(await readFile(join(directory, file), 'utf8'), file === sums ? manifest('new') : 'new' + file);
  }
  assert.deepEqual((await readdir(directory)).sort(), [...names, 'release'].sort());
});

test('release download cleanup requires the pinned name, digest and a real cache directory', async t => {
  const root = await scratch(t, 'install archives');
  const cache = join(root, '.cache');
  const credits = join(cache, 'p6-notices');
  const archive = 'chromium-cft-158.0.8127.0.zip';
  const emulator = 'emulatorjs-4.2.3.7z';
  const hash = createHash('sha256').update('verified').digest('hex');
  const emu = { emulatorjs_version: '4.2.3', release_sha256: hash };
  const notices = { archive, archiveSha256: hash };
  await mkdir(cache);
  await mkdir(join(root, 'outside'));
  await writeFile(join(root, 'outside', archive), 'verified');
  await symlink(join(root, 'outside'), credits);
  await writeFile(join(cache, emulator), 'modified');
  await writeFile(join(cache, 'emulator-network-core.data'), 'verified');
  await release.discardInstallArchives(root, emu, notices);
  assert.equal(await readFile(join(credits, archive), 'utf8'), 'verified');
  assert.equal(await readFile(join(cache, emulator), 'utf8'), 'modified');
  await rm(credits);
  await mkdir(credits);
  await writeFile(join(credits, archive), 'verified');
  await writeFile(join(cache, emulator), 'verified');
  await release.discardInstallArchives(root, emu, { ...notices, archive: '../../outside/' + archive });
  assert.equal(await readFile(join(root, 'outside', archive), 'utf8'), 'verified');
  await release.discardInstallArchives(root, emu, notices);
  assert.deepEqual(await readdir(credits), []);
  assert.deepEqual((await readdir(cache)).sort(), ['emulator-network-core.data', 'p6-notices']);
});
