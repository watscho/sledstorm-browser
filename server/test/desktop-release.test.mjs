import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assetPaths } from '../../packaging/windows/private-inputs.mjs';
import { acceptInput, fetchInput, inputURL, requireInputs } from '../../packaging/release/inputs.mjs';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

test('only the reviewed snapshot can supply locked release inputs', async () => {
  const inputs = await assetPaths();
  requireInputs(inputs);
  assert.equal(inputURL('network-core.data'),
    'https://raw.githubusercontent.com/watscho/sledstorm-browser/1f5deecfc0577773f808b6f6eee661f634a70306/inputs/network-core.data');
  for (const name of ['../foo', '/root', 'x?a', 'a//x', 'https://example.test/x', 'a%2fb'])
    assert.throws(() => inputURL(name));
  inputs.delete('network-core.data');
  assert.throws(() => requireInputs(inputs));
  inputs.set('replacement.exe', {sha256: '0'.repeat(64)});
  assert.throws(() => requireInputs(inputs));
});

test('reject altered emulator inputs before any platform stages them', () => {
  const bytes = Buffer.from('fixture');
  const hash = createHash('sha256').update(bytes).digest('hex');
  acceptInput('network-core.data', bytes, hash);
  assert.throws(() => acceptInput('network-core.data', Buffer.from('tampered'), hash));
  assert.throws(() => acceptInput('network-core.data', bytes, undefined));
});

test('a busy download server gets four tries before a release input counts as missing', async () => {
  const pauses = [];
  const wait = async ms => { pauses.push(ms); };
  const answers = [async () => new Response('busy', {status: 429}), async () => { throw new TypeError('reset'); },
    async () => new Response('fixture')];
  const urls = [];
  const bytes = await fetchInput('network-core.data', url => { urls.push(url); return answers.shift()(); }, wait);
  assert.equal(bytes.toString(), 'fixture');
  assert.deepEqual(urls, Array(3).fill(inputURL('network-core.data')));
  assert.deepEqual(pauses, [5000, 15000]);
  let tries = 0;
  await assert.rejects(fetchInput('network-core.data', async () => { tries++; return new Response('', {status: 429}); }, wait),
    /Release input unavailable: network-core\.data \(HTTP 429\)/);
  assert.equal(tries, 4);
});

test('the Linux build fetches its pinned runtime without the shared API limit', async () => {
  const script = await read('packaging/linux/build.sh');
  assert.doesNotMatch(script, /api\.github\.com/);
  assert.match(script, /fetch runtime https:\/\/github\.com\/AppImage\/type2-runtime\/releases\/download\/continuous\/runtime-x86_64 \\\n    617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46/);
  assert.equal(script.match(/--retry 4 --retry-all-errors/g).length, 2);
});

test('Mac desktop mode requires a tunnel program and locked emulator resources', async () => {
  const { desktopMode, checkDesktopResources } = await import('../scripts/stage-resources.mjs');
  const { pins } = await import('../../packaging/windows/payload.mjs');
  assert.equal(desktopMode({}), false);
  assert.equal(desktopMode({ SLED_DESKTOP_RELEASE: '1' }), true);
  const manifest = { cloudflared: { binarySha256: 'a'.repeat(64) }, emulator: {coreData: pins['network-core.data'],
    nativeBuild: pins['native-build.json'], webgl2: pins['enge-hardware.js']} };
  checkDesktopResources(manifest);
  assert.throws(() => checkDesktopResources({...manifest, cloudflared: null}));
  for (const key of Object.keys(manifest.emulator)) {
    assert.throws(() => checkDesktopResources({...manifest, emulator: {...manifest.emulator, [key]: '0'.repeat(64)}}));
  }
  assert.match(await read('server/scripts/stage-resources.mjs'), /const program = await pinnedCloudflared/);
  assert.match(await read('server/src/serve.ts'), /tunnels: unprobed/);
  assert.match(await read('server/scripts/macos-release.mjs'), /checkDesktopResources\(manifest\)/);
  assert.match(await read('web/app.js'), /'#copy-invite'\)\.hidden = [^;]*localOnly/);
});

test('a prepared core with older socket code never reaches a Mac package', async () => {
  const { checkSocketCode } = await import('../scripts/stage-resources.mjs');
  const socket = await read('research/emulator/retroarch-socket.js');
  checkSocketCode('Module["callMain"]=callMain;\n' + socket + '\nrun();', socket);
  for (const loader of ['', 'Module["callMain"]=callMain;', socket.replace('sledRead', 'sledSeen')])
    assert.throws(() => checkSocketCode(loader, socket), /prepare-emulator\.py --native/);
  assert.match(await read('server/scripts/stage-resources.mjs'), /checkSocketCode\(await run\('\/usr\/bin\/unzip', \['-p', corePath/);
});

test('both hosted build scripts restrict the desktop exception to the shared main job', async () => {
  for (const file of ['packaging/windows/Hosted.ps1', 'packaging/linux/build.sh']) {
    const source = await read(file);
    for (const token of ['refs/heads/main', 'SLED_DESKTOP_RELEASE', 'GITHUB_WORKFLOW_REF',
      'watscho/sledstorm-browser/.github/workflows/desktop-release.yml@refs/heads/main',
      'workflow_dispatch', 'github-hosted', '1448534235', 'GITHUB_TRIGGERING_ACTOR'])
      assert.ok(source.includes(token), file + ': ' + token);
  }
  assert.match(await read('packaging/windows/Hosted.ps1'), /refs\/heads\/w1-windows-tests/);
  assert.match(await read('packaging/linux/build.sh'), /refs\/heads\/l4-linux-tests/);
});
test('Windows checks the extracted and installed EXE versions and both Mac bundle versions are pinned', async () => {
  const script = await read('packaging/windows/Build.ps1');
  for (const token of ['AssemblyVersion', 'AssemblyFileVersion', 'Confirm-Version "$Directory\\SledStorm.exe"',
    'Confirm-Version $setup', 'FilePrivatePart', 'GITHUB_OUTPUT', 'sums=']) assert.ok(script.includes(token), token);
  assert.match(script, /& \$compiler @flags .*Version\.cs"/);
  const mac = await read('server/scripts/macos-release.mjs');
  assert.match(mac, /'CFBundleShortVersionString', 'CFBundleVersion'[\s\S]{1,140}manifest.app.version/);
});

test('macOS reuses the five shared license files and rejects a substituted copy', async () => {
  const { desktopLicenses } = await import('../scripts/stage-resources.mjs');
  const { lockedNotice } = await import('../scripts/macos-notices.mjs');
  const names = [...(await assetPaths()).keys()].filter(k => k.startsWith('licenses/'));
  assert.equal(names.length, 5);
  assert.deepEqual(desktopLicenses.map(name => 'licenses/' + name), names);
  const file = new URL(import.meta.url);
  const expected = createHash('sha256').update(await readFile(file)).digest('hex');
  assert.equal(await lockedNotice(file, expected), file);
  await assert.rejects(lockedNotice(file, '0'.repeat(64)), /Checksum mismatch/);
  assert.match(await read('server/scripts/macos-notices.mjs'), /desktopMode\(\) && desktopLicenses\.includes\(name\)\s*\? await lockedNotice/);
});
