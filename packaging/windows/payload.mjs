// File selection is shared by the two Windows formats. All non-source inputs
// are supplied by the approved runner. Never recurse over a checkout or cache.
import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJson, repoRoot, sha256File } from '../../server/scripts/lib.mjs';
import { RELEASE_WEB_FILES, HARDWARE_RENDERER_FILE, checkNativePatches, desktopPins } from '../../server/scripts/stage-resources.mjs';

export const pins = {
  'node.exe': 'f5109dc868ec38703ad8f305e0aceece717cb60d4889873f434017af4e96cccb',
  ...desktopPins,
};

export function files() {
  return [
    ...RELEASE_WEB_FILES.filter(name => name !== HARDWARE_RENDERER_FILE).map(name => 'web/' + name),
    ...['config-store', 'dedicated', 'delivery-limit', 'disc-folder', 'emulator-assets', 'game-data', 'host-service',
      'log', 'network', 'owned-process', 'paths', 'room', 'runtime-http', 'self', 'stack', 'tunnel', 'tunnel-probe',
      'windows-launcher'].map(name => 'server/src/' + name + '.ts'),
    ...['dedicated-runtime', 'emulator-assets', 'public-server', 'retroarch-relay'].map(name => 'research/network/' + name + '.mjs'),
    'admin/view.js', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/licenses/port-LICENSE.txt', 'VERSION',
  ];
}

export const wsFiles = ['package.json', 'LICENSE', 'index.js', 'wrapper.mjs', 'browser.js',
  ...['buffer-util', 'constants', 'event-target', 'extension', 'limiter', 'permessage-deflate', 'receiver', 'sender',
    'stream', 'subprotocol', 'validation', 'websocket-server', 'websocket'].map(name => 'lib/' + name + '.js')];

export function verifyDigest(name, actual, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) throw new Error('Unapproved SHA-256 for ' + name);
}

export const native = ['research/emulator/sled-enhanced.c', 'research/emulator/sled-view.c', 'research/emulator/sled-view.h'];

// The binary and the entire native-build.json must already match their
// independent pins. The private checkout has no compiler or patch scripts.
export async function checkPrebuilt(build, digest = path => sha256File(join(repoRoot, path))) {
  if (Object.keys(build.patches).length !== native.length + 1) throw new Error('Unexpected patch set');
  const tool = 'tools/prepare-emulator-native.py';
  verifyDigest(tool, build.patches[tool], 'fc89703bee69c340fae2341d66e77743876b2fbedc1ef33051f689fa94cb7b18');
  for (const path of native) verifyDigest(path, await digest(path), build.patches[path]);
}

export function markWindows(html) {
  if (!html.includes('<html lang="en">')) throw new Error('Unexpected game page');
  return html.replace('<html lang="en">', '<html lang="en" data-launcher="windows">');
}

// Reuse the project's PNGs, preserving the original pixels.
function icon(icns) {
  const images = [];
  for (let i = 8; i < icns.length;) {
    const length = icns.readUInt32BE(i + 4);
    if (length < 8 || i + length > icns.length) throw new Error('Invalid application icon');
    if (['ic11', 'ic12', 'ic07', 'ic08'].includes(icns.toString('ascii', i, i + 4)))
      images.push(icns.subarray(i + 8, i + length));
    i += length;
  }
  if (images.length !== 4) throw new Error('Missing application icon sizes');
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const entry = 6 + index * 16;
    header[entry] = header[entry + 1] = image.readUInt32BE(16) % 256;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(image.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

// Standalone x64 release binaries, verified against Cloudflare's published SHA-256 values.
// Only package builders fetch files. Installed launchers never download programs.
export async function stageTunnel(root, platform, get = fetch, offlineInputs = null) {
  const windows = platform === 'win32';
  if (!windows && platform !== 'linux') throw new Error('Unsupported desktop target');
  const file = windows ? 'cloudflared-windows-amd64.exe' : 'cloudflared-linux-amd64';
  const hash = windows ? '2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343'
    : '1f99fb518b83dec2ba8d870a7cc991d82a77e6196295a3d2754ba17ab9f91872';
  const { texts } = await readJson(join(repoRoot, 'packaging/macos/notices.lock.json'));
  async function stageFile(url, name, digest, mode) {
    let bytes;
    if (offlineInputs) {
      const source = join(offlineInputs, name.replace(/^docs\//, ''));
      if (!(await lstat(source)).isFile()) throw new Error('Expected regular file for ' + name);
      bytes = await readFile(source);
    } else {
      const response = await get(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error('Download failed for ' + name + ' (HTTP ' + response.status + ')');
      bytes = new Uint8Array(await response.arrayBuffer());
    }
    verifyDigest(name, createHash('sha256').update(bytes).digest('hex'), digest);
    const target = join(root, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { flag: 'wx', mode });
  }
  await stageFile('https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/' + file,
    windows ? 'bin/cloudflared.exe' : 'bin/cloudflared', hash, 0o755);
  for (const name of ['cloudflared-LICENSE.txt', 'Go-LICENSE.txt'])
    await stageFile(texts[name].url, 'docs/licenses/' + name, texts[name].sha256, 0o644);
}

async function stage(inputs, work) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires an approved Windows x64 runner');
  const root = join(work, 'payload');
  await mkdir(root);
  const hosted = process.argv[4] === '--locked-prebuilt';
  await stageTunnel(root, process.platform, fetch, hosted ? null : inputs);
  async function copy(source, name, hash) {
    if (!(await lstat(source)).isFile()) throw new Error('Expected regular file for ' + name);
    const target = join(root, name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    if (hash !== undefined) verifyDigest(name, await sha256File(target), hash);
  }
  for (const name of files()) await copy(join(repoRoot, name), name);
  const index = join(root, 'web/index.html');
  await writeFile(index, markWindows(await readFile(index, 'utf8')));
  await writeFile(join(root, 'package.json'), '{"private":true,"type":"module"}\n');
  await writeFile(join(root, 'portable.flag'), '');
  await writeFile(join(work, 'SledStorm.ico'), icon(await readFile(join(repoRoot, 'packaging/macos/AppIcon.icns'))));
  for (const name of wsFiles) await copy(join(work, 'package', name), 'node_modules/ws/' + name);
  const lock = join(repoRoot, 'emulator.lock.json');
  await copy(lock, 'emulator/emulator.lock.json');
  for (const [name, hash] of Object.entries((await readJson(lock)).files)) {
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(name) || name.includes('..')) throw new Error('Invalid emulator asset');
    await copy(join(inputs, 'emulatorjs', name), 'emulator/emulatorjs/' + name, hash);
  }
  for (const [name, hash] of Object.entries(pins)) {
    const target = name === 'node.exe' ? name : name === 'enge-hardware.js' ? 'web/' + HARDWARE_RENDERER_FILE : 'emulator/' + name;
    await copy(join(inputs, name), target, hash);
  }
  const stamp = await readJson(join(root, 'emulator/native-build.json'));
  if (hosted) {
    await checkPrebuilt(stamp);
  } else await checkNativePatches(stamp);
  const { texts } = await readJson(join(repoRoot, 'packaging/macos/notices.lock.json'));
  for (const name of ['Node-LICENSE.txt', 'RetroArch-COPYING.txt', 'PCSX-ReARMed-COPYING.txt', 'Lightrec-COPYING.txt', 'libchdr-LICENSE.txt'])
    await copy(join(inputs, 'licenses', name), 'docs/licenses/' + name, texts[name].sha256);
}

if (import.meta.main) await stage(process.argv[2], process.argv[3]);
