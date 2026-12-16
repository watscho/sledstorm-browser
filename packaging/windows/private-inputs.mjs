// List or copy reviewed inputs locally. No builds, network or directory walks.
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { repoRoot, readJson, sha256File } from '../../server/scripts/lib.mjs';
import { checkPrebuilt, files, native, pins, verifyDigest } from './payload.mjs';

const inputs = [
  '.github/workflows/windows-private.yml',
  ...['Build.ps1', 'Hosted.ps1', 'Host.cs', 'Launcher.cs', 'Setup.iss', 'payload.mjs', 'private-inputs.mjs', 'private.gitattributes',
    'smoke.mjs', 'verify-ws.mjs', 'Check-Launcher.ps1', 'ci-report.mjs', 'profiles.mjs',
    'profile-client.mjs'].map(name => 'packaging/windows/' + name),
  'packaging/macos/AppIcon.icns', 'packaging/macos/notices.lock.json', 'emulator.lock.json',
  'server/package-lock.json', 'server/scripts/lib.mjs', 'server/scripts/stage-resources.mjs',
  'server/scripts/fetch-chromium.mjs', 'server/scripts/fetch-cloudflared.mjs',
  'server/test/fixtures.ts', 'server/test/windows-launcher.test.ts', 'server/test/private-windows.test.mjs',
  'research/network/retroarch-relay.test.mjs', 'research/emulator/retroarch-socket.js', ...native,
  'web/launch-mode.test.mjs', 'web/room-restore.test.mjs', 'web/retroarch-pacing.test.mjs', 'web/retroarch-netplay.test.mjs',
];

export function sourcePaths(runtime = files()) {
  const allowed = new Set(files());
  for (const name of runtime) if (!allowed.has(name)) throw new Error('Unexpected runtime source ' + name);
  return [...runtime, ...inputs];
}

export async function assetPaths() {
  const assets = new Map();
  const resources = 'dist/macos/Sled Storm Server.app/Contents/Resources';
  function add(name, path, sha256) {
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name) || name.includes('..') || assets.has(name) ||
        !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid asset ' + name);
    assets.set(name, { path, sha256 });
  }
  add('network-core.data', '.cache/emulator-network-core.data', pins['network-core.data']);
  add('native-build.json', '.cache/emulator-native-build.json', pins['native-build.json']);
  add('enge-hardware.js', resources + '/web/generated/enge-hardware.js', pins['enge-hardware.js']);
  const emulator = await readJson(join(repoRoot, 'emulator.lock.json'));
  for (const [name, hash] of Object.entries(emulator.files)) add('emulatorjs/' + name, 'vendor/emulatorjs/' + name, hash);
  const { texts } = await readJson(join(repoRoot, 'packaging/macos/notices.lock.json'));
  for (const name of ['Node-LICENSE.txt', 'RetroArch-COPYING.txt', 'PCSX-ReARMed-COPYING.txt', 'Lightrec-COPYING.txt', 'libchdr-LICENSE.txt'])
    add('licenses/' + name, resources + '/licenses/' + name, texts[name].sha256);
  return assets;
}

function validatePath(path) {
  for (const part of path.split('/')) {
    if (!/^[\w. -]+$/.test(part) || /^(?:\.|\.\.|\.git)$/i.test(part) || /[ .]$/.test(part))
      throw new Error('Invalid path in input list');
  }
}

async function regularSource(root, path) {
  validatePath(path);
  const source = join(root, path);
  if (!(await lstat(source)).isFile() || await realpath(source) !== join(await realpath(root), path))
    throw new Error('Expected a regular file ' + path);
  return source;
}

export async function inventory() {
  return inventoryFor(sourcePaths());
}

export async function inventoryFor(paths) {
  const root = await realpath(repoRoot);
  const selected = [];
  async function check(name, path, expected) {
    validatePath(name);
    const source = await regularSource(root, path);
    const sha256 = await sha256File(source);
    if (expected !== undefined) verifyDigest(name, sha256, expected);
    selected.push({ name, path, sha256 });
  }
  await check('.gitattributes', 'packaging/windows/private.gitattributes');
  for (const name of paths) await check(name, name);
  const assets = await assetPaths();
  for (const [name, entry] of assets) await check('inputs/' + name, entry.path, entry.sha256);
  await checkPrebuilt(await readJson(join(root, assets.get('native-build.json').path)));
  return selected;
}

export async function copyInput(root, destination, { name, path, sha256 }) {
  validatePath(name);
  const bytes = await readFile(await regularSource(root, path));
  verifyDigest(name, createHash('sha256').update(bytes).digest('hex'), sha256);
  const target = join(destination, name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
}

if (import.meta.main) {
  const entries = await inventory();
  if (process.argv.length === 2) console.log(JSON.stringify(entries, null, 2));
  else if (process.argv.length === 3 && process.argv[2] === '--snapshot') {
    const destination = await mkdtemp(join(tmpdir(), 'w1-sources-'));
    for (const entry of entries) await copyInput(repoRoot, destination, entry);
    console.log(destination);
  } else throw new Error('Usage: node packaging/windows/private-inputs.mjs [--snapshot]');
}
