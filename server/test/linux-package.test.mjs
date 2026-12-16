import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { files, pins, verifyDigest } from '../../packaging/windows/payload.mjs';
import { linuxSources } from '../../packaging/linux/inputs.mjs';
import { linuxPage, iconPNG, assetTarget } from '../../packaging/linux/payload.mjs';
import { assetPaths } from '../../packaging/windows/private-inputs.mjs';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

test('Linux shares release files with the local host, excluding unrelated build and player data', () => {
  const sources = linuxSources();
  assert.equal(new Set(sources).size, sources.length);
  for (const name of [...files(), 'packaging/linux/launcher.py', 'packaging/windows/profiles.mjs',
    'packaging/linux/build.sh', '.github/workflows/linux.yml']) assert.ok(sources.includes(name), name);
  for (const name of sources) assert.doesNotMatch(name,
    /(\.\.|^tools\/|^dist\/|^\.cache|^inputs\/|node_modules|\.exe$|\.bin$|\.cue$|\.sledsave$|windows-private\.yml|\.ps1$)/i);
});

test('pinned Linux assets have separate bounded destinations', async () => {
  const assets = await assetPaths();
  assert.equal(assets.size, 16);
  assert.equal(assetTarget('network-core.data'), 'emulator/network-core.data');
  assert.equal(assetTarget('enge-hardware.js'), 'web/generated/enge-hardware.js');
  assert.equal(assetTarget('licenses/Node-LICENSE.txt'), 'docs/licenses/Node-LICENSE.txt');
  assert.equal(assetTarget('emulatorjs/loader.js'), 'emulator/emulatorjs/loader.js');
  for (const key of ['../test', 'node.exe', 'licenses/../../file', 'emulatorjs//x'])
    assert.throws(() => assetTarget(key));
  for (const [name, {sha256}] of assets) {
    if (pins[name]) assert.equal(pins[name], sha256);
    assert.throws(() => verifyDigest(name, '0'.repeat(64), sha256));
  }
});

test('Linux metadata selects packaged mode, supports public links and uses the existing 256px icon', async () => {
  assert.match(linuxPage(await read('web/index.html')), /data-launcher="linux"/);
  assert.throws(() => linuxPage('<html>'));
  const client = await read('web/app.js');
  assert.match(client, /const packaged = .*'linux'/);
  assert.doesNotMatch(client, /'#copy-invite'\)\.hidden = .*'linux'/);
  const png = iconPNG(await readFile(new URL('../../packaging/macos/AppIcon.icns', import.meta.url)));
  assert.equal(png.readUInt32BE(16), 256);
  assert.throws(() => iconPNG(Buffer.alloc(10)));
});

test('Linux builds and verifies the two layouts before emitting checksums', async () => {
  const script = await read('packaging/linux/build.sh');
  let previous = -1;
  for (const step of ['sha256sum -c', 'tar -xJf', 'verify-ws.mjs', 'tar -xzf', 'payload.mjs',
    'mksquashfs', 'dpkg-deb --build', '--appimage-extract', 'diff -qr', 'check_launcher "$image"',
    'check_profiles "$app_root"', 'sudo dpkg -i', 'check_launcher /usr/bin/sled-storm',
    'check_profiles /opt/sled-storm', 'sudo dpkg -i', 'check_launcher /usr/bin/sled-storm',
    'sudo dpkg -r', 'check_profiles_saved', '> SHA256SUMS']) {
    const at = script.indexOf(step, previous + 1);
    assert.ok(at > previous, step);
    previous = at;
  }
  assert.doesNotMatch(script, /--no-sandbox|npm install|cloudflared/);
});
