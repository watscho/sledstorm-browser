import { copyFile, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { readJson, repoRoot, sha256File } from '../../server/scripts/lib.mjs';
import { HARDWARE_RENDERER_FILE } from '../../server/scripts/stage-resources.mjs';
import { assetPaths } from '../windows/private-inputs.mjs';
import { checkPrebuilt, files, stageTunnel, verifyDigest, wsFiles } from '../windows/payload.mjs';

export function linuxPage(html) {
  if (!html.includes('<html lang="en">')) throw new Error('Unexpected game page');
  return html.replace('<html lang="en">', '<html lang="en" data-launcher="linux">');
}

export function iconPNG(bytes) {
  for (let i = 8; i + 8 <= bytes.length;) {
    const length = bytes.readUInt32BE(i + 4);
    if (length < 8 || i + length > bytes.length) break;
    if (bytes.toString('ascii', i, i + 4) === 'ic08') {
      const png = bytes.subarray(i + 8, i + length);
      if (png.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
          png.readUInt32BE(16) === 256 && png.readUInt32BE(20) === 256) return png;
    }
    i += length;
  }
  throw new Error('Missing 256px application icon');
}

export function assetTarget(name) {
  if (name === 'enge-hardware.js') return 'web/' + HARDWARE_RENDERER_FILE;
  if (name === 'network-core.data' || name === 'native-build.json') return 'emulator/' + name;
  if (/^(licenses|emulatorjs)(\/[\w-][\w.-]*)+$/.test(name))
    return (name.startsWith('licenses/') ? 'docs/' : 'emulator/') + name;
  throw new Error('Unexpected Linux asset ' + name);
}

async function stage(work) {
  if (process.platform !== 'linux' || process.arch !== 'x64' || process.env.GITHUB_ACTIONS !== 'true')
    throw new Error('Linux x64 Actions required');
  const root = join(work, 'payload');
  await mkdir(root);
  await stageTunnel(root, process.platform);
  async function copy(source, name, hash) {
    if (!(await lstat(source)).isFile()) throw new Error('Expected regular file ' + name);
    const target = join(root, name);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    if (hash) verifyDigest(name, await sha256File(target), hash);
  }
  for (const name of [...files(), 'docs/linux.md']) await copy(join(repoRoot, name), name);
  for (const name of wsFiles) await copy(join(work, 'package', name), 'node_modules/ws/' + name);
  await copy(join(work, 'package/LICENSE'), 'docs/licenses/ws-LICENSE.txt');
  await copy(join(work, 'AppImage-LICENSE.txt'), 'docs/licenses/AppImage-LICENSE.txt');
  await copy(process.execPath, 'node');
  await copy(join(repoRoot, 'emulator.lock.json'), 'emulator/emulator.lock.json');
  for (const [name, { sha256 }] of await assetPaths())
    await copy(join(repoRoot, 'inputs', name), assetTarget(name), sha256);
  await checkPrebuilt(await readJson(join(root, 'emulator/native-build.json')));
  const index = join(root, 'web/index.html');
  await writeFile(index, linuxPage(await readFile(index, 'utf8')));
  await writeFile(join(root, 'package.json'), '{"private":true,"type":"module"}\n');
  await writeFile(join(root, 'sled-storm.png'), iconPNG(await readFile(join(repoRoot, 'packaging/macos/AppIcon.icns'))));
  for (const name of ['AppRun', 'launcher.py', 'sled-storm.desktop'])
    await copy(join(repoRoot, 'packaging/linux', name), name);
}

if (import.meta.main) await stage(process.argv[2]);
