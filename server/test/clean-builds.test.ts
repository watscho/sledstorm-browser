import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createHash } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import * as release from '../scripts/macos-release.mjs';
import * as build from '../scripts/lib.mjs';
import { cleanDist, runningFrom } from '../scripts/clean-dist.mjs';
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

const application = 'Sled Storm Server.app';
const sumsOf = (files: string[]) => files.map(file => `${'a'.repeat(64)}  ${file}\n`).join('');

test('a build leaves only its own files in dist and moves the rest to the Trash', async t => {
  const { root, directory, bin, put, trash } = await setup(t);
  const dist = join(root, 'dist');
  const old = [...formats.map(suffix => name('1.5.0', suffix)), name('1.5.0', 'macos-arm64-signed.zip'), name('1.6.0', 'macos-arm64-preview.dmg'),
    'Performance.dmg', 'SHA256SUMS.txt', 'release-a1B2c3'];
  const kept = [name('1.6.0', 'macos-arm64-preview.zip'), name('1.6.0'), name('1.6.0', 'macos-arm64-notarized.zip'), name('1.10.0'), 'rollback-a1B2c3', '.DS_Store'];
  for (const file of [...old, ...kept]) await put(file);
  await put('SHA256SUMS.txt', sumsOf([name('1.5.0')]));
  await mkdir(join(directory, application));
  for (const folder of ['sea', 'verify', 'online', 'macos-2026-12-27']) await mkdir(join(dist, folder));
  await writeFile(join(dist, 'README.md'), 'Version 1.5.0');
  // A link goes, and what it leads to stays.
  await writeFile(join(root, 'external'), 'leave alone');
  await symlink(join(root, 'external'), join(dist, 'link'));

  const build = { version: '1.6.0', made: [name('1.6.0', 'macos-arm64-preview.zip')] };
  const removed = await cleanDist(dist, build, trash);
  assert.deepEqual((await readdir(bin)).sort(), [...old, 'online', 'macos-2026-12-27', 'README.md', 'link'].sort());
  assert.equal(removed.length, old.length + 4);
  assert.deepEqual((await readdir(dist)).sort(), ['macos', 'sea', 'verify']);
  assert.deepEqual((await readdir(directory)).sort(), [...kept, application].sort());
  assert.equal(await readFile(join(root, 'external'), 'utf8'), 'leave alone');
  assert.deepEqual(await cleanDist(dist, build, async () => assert.fail('nothing is left to move')), []);
});

test('the checksums of a release stay with its archives, and a preview of an earlier build goes', async t => {
  const { root, directory, bin, put, trash } = await setup(t);
  const release = formats.map(suffix => name('1.6.0', suffix));
  const preview = name('1.6.0', 'macos-arm64-preview.zip');
  for (const file of [...release, preview]) await put(file);
  await put('SHA256SUMS.txt', sumsOf(release));
  await mkdir(join(directory, application));
  await cleanDist(join(root, 'dist'), { version: '1.6.0' }, trash);
  assert.deepEqual(await readdir(bin), [preview]);
  assert.deepEqual((await readdir(directory)).sort(), [...release, 'SHA256SUMS.txt', application].sort());
});

test('without a finished build, in a linked folder or without a Trash nothing is lost', async t => {
  const { root, directory, bin, put, trash } = await setup(t);
  const dist = join(root, 'dist');
  const old = name('1.5.0');
  await put(old);
  await assert.rejects(cleanDist(dist, { version: '1.6.0' }, trash), /application/);
  await mkdir(join(directory, application));
  await assert.rejects(cleanDist(dist, { version: '1.6.0', made: [name('1.6.0')] }, trash), /Missing/);
  await symlink(dist, join(root, 'linked'));
  await assert.rejects(cleanDist(join(root, 'linked'), { version: '1.6.0' }, trash), /linked/);
  await assert.rejects(cleanDist(dist, { version: '1.6.0' }, async () => { throw new Error('Trash unavailable'); }), /Trash unavailable/);
  assert.deepEqual(await readdir(bin), []);
  assert.equal(await readFile(join(directory, old), 'utf8'), old);
});

test('a build is refused while a program runs from dist', () => {
  const dist = '/Users/owner/sled storm/dist';
  const server = `${dist}/macos/${application}/Contents/Helpers/SledStormServer serve --launcher`;
  assert.deepEqual(runningFrom(dist, ['/bin/zsh', server, `grep ${dist}/macos`, `${dist}-old/sea/SledStormServer serve`]), [server]);
});

test('a standalone rebuild cannot invalidate the published DMG checksum', async t => {
  const { directory, put } = await setup(t);
  const image = name('1.2.0');
  assert.equal(await release.dmgName(directory, '1.2.0'), image);
  await put('SHA256SUMS.txt', `${'a'.repeat(64)}  ${image}\n`);
  assert.equal(await release.dmgName(directory, '1.2.0'), name('1.2.0', 'macos-arm64-preview.dmg'));
  assert.equal(await release.dmgName(directory, '1.3.0'), name('1.3.0'));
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
