import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { repoRoot } from '../scripts/lib.mjs';
import { checkPrebuilt, files, pins } from '../../packaging/windows/payload.mjs';
import { sourcePaths, assetPaths } from '../../packaging/windows/private-inputs.mjs';

const read = file => readFile(join(repoRoot, file), 'utf8');

test('private test inputs include the runtime, exclude profiles and have no source history', async () => {
  const sources = sourcePaths(files());
  assert.equal(new Set(sources).size, sources.length);
  for (const file of [...files(), 'packaging/windows/Build.ps1', 'packaging/windows/Setup.iss',
    'web/retroarch-pacing.test.mjs', 'research/emulator/retroarch-socket.js', '.github/workflows/windows-private.yml'])
    assert.ok(sources.includes(file), file);
  for (const name of sources) {
    assert.doesNotMatch(name, /(^|\/)(?:tools|game|saves|node_modules|\.git|\.cache|dist)\/|\.exe$|\.pfx$|\.env|\.bin$|\.cue$|\.sledsave$/i);
  }
  for (const invalid of ['../key', 'web/../../private', 'web\\game.bin', 'game/disc.bin', '.env', '/logs', 'web/token.pfx'])
    assert.throws(() => sourcePaths([invalid]));
  const inputs = await assetPaths();
  assert.equal(inputs.size, 16);
  assert.equal(inputs.get('network-core.data').sha256, pins['network-core.data']);
  assert.equal(inputs.get('enge-hardware.js').sha256, pins['enge-hardware.js']);
  for (const [name, entry] of inputs) {
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(name, /(\.\.|cloudflared|\.exe|\.bin|\.cue|\.pfx)/i);
  }
});

test('hosted prebuilt validation rejects wrong stamp and modified native source', async () => {
  const paths = ['research/emulator/sled-enhanced.c', 'research/emulator/sled-view.c', 'research/emulator/sled-view.h'];
  const build = { patches: Object.fromEntries(paths.map(path => [path, 'a'.repeat(64)])) };
  build.patches['tools/prepare-emulator-native.py'] = 'fc89703bee69c340fae2341d66e77743876b2fbedc1ef33051f689fa94cb7b18';
  const seen = [];
  const digest = async path => { seen.push(path); return 'a'.repeat(64); };
  await checkPrebuilt(build, digest);
  assert.deepEqual(seen, paths);
  await assert.rejects(checkPrebuilt(build, async () => 'b'.repeat(64)));
  build.patches['tools/prepare-emulator-native.py'] = '0'.repeat(64);
  await assert.rejects(checkPrebuilt(build, digest));
});

function ordered(text, ...checks) {
  let index = 0;
  for (const check of checks) {
    const next = text.indexOf(check, index);
    assert.ok(next >= 0, 'Missing or out of order: ' + check);
    index = next + check.length;
  }
}

test('only the exact owner test branch can run on a standard public runner', async () => {
  const job = await read('.github/workflows/windows-private.yml');
  assert.match(job, /push:\s+branches: \[w1-windows-tests\]/);
  const guard = job.slice(job.indexOf('if:'), job.indexOf('runs-on:'));
  for (const predicate of ["github.event_name == 'push'", 'github.event.repository.private == false',
    "github.repository == 'watscho/sledstorm-browser'", "github.repository_id == '1448534235'",
    "github.actor == 'watscho'", "github.triggering_actor == 'watscho'", "github.ref == 'refs/heads/w1-windows-tests'",
    'github.event.repository.fork == false', "github.run_attempt == '1'", 'github.event.deleted == false'])
    assert.ok(guard.includes(predicate), predicate);
  assert.match(job, /runs-on: windows-2025/);
  assert.match(job, /persist-credentials: false/);
  assert.doesNotMatch(job, /pull_request|schedule:|workflow_dispatch|id-token|self-hosted|always\(\)|continue-on-error/);
  assert.deepEqual([...job.matchAll(/uses: (.*)/g)].map(m => m[1].split(' ')[0]),
    ['actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803']);
  const ref = "$env:GITHUB_REF -cne 'refs/heads/w1-windows-tests'";
  ordered(job, ref, 'Invoke-RestMethod', '$repo.id', '$repo.visibility', '$repo.fork', '$repo.full_name',
    'actions/checkout', 'Build.ps1 -Hosted', 'Invoke-RestMethod', '$repo.id', '$repo.visibility', '$repo.fork', '$repo.full_name');
  assert.ok((await read('packaging/windows/Hosted.ps1')).includes(ref));
});

test('public Actions logs never contain an artifact upload or published release', async () => {
  const job = await read('.github/workflows/windows-private.yml');
  assert.doesNotMatch(job, /upload-artifact|actions\/cache|draft\s*=\s*\$false|gh release|Method (Put|Patch)|browser_download_url/i);
  ordered(job, 'Build.ps1 -Hosted', '$files.Count -ne 3', '$lines.Count -ne 2', 'Get-FileHash',
    'Checksum mismatch', 'draft = $true', 'target_commitish = $env:GITHUB_SHA',
    '-Method Post', '$release.draft', 'uploads.github.com', '-InFile', '$asset.digest', '$final.draft', '$final.assets');
});

test('hosted dependencies are verified before use, and only the checked outputs reach the draft', async () => {
  const setup = await read('packaging/windows/Hosted.ps1');
  for (const required of ['Get-AuthenticodeSignature', 'SignerCertificate', 'OpenJS Foundation', 'Pyrsys',
    'Microsoft Corporation', 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe',
    'a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c',
    'https://registry.npmjs.org/ws/-/ws-8.22.1.tgz', 'RUNNER_ENVIRONMENT'])
    assert.ok(setup.includes(required), required);
  assert.ok(setup.indexOf('Confirm-Hash $installer') >= 0);
  assert.ok(setup.indexOf('Confirm-HostedTool $installer') > setup.indexOf('Confirm-Hash $installer'));
  assert.ok(setup.indexOf('Invoke-CheckedProgram $installer') > setup.indexOf('Confirm-HostedTool $installer'));
  assert.doesNotMatch(setup, /SkipCertificateCheck|ExecutionPolicy|cloudflared|Set-MpPreference/);
  const build = await read('packaging/windows/Build.ps1');
  assert.ok(build.includes(pins['node.exe']));
  assert.ok(build.includes('Confirm-Hash $approval $env:SLED_WINDOWS_POLICY_SHA256'));
  assert.ok(build.includes('verify-ws.mjs') && build.indexOf('verify-ws.mjs') < build.indexOf('& $tar '));
  ordered(setup, 'Confirm-HostedTool $installer', 'Invoke-CheckedProgram $installer',
    'Confirm-HostedTool $iscc', 'Confirm-Hash $node', 'Confirm-HostedTool $node');
  ordered(build, 'Test-Layout $portable $true', 'Invoke-CheckedProgram $setup', 'Test-Layout $installed $false',
    'Invoke-CheckedProgram $setup', 'Test-Layout $installed $false', 'unins000.exe', 'Uninstall check failed',
    'SHA256SUMS', 'Move-Item -LiteralPath $candidate');
  assert.match(build, /--locked-prebuilt/);
  const job = await read('.github/workflows/windows-private.yml');
  for (const file of ['-portable.zip', '-setup.exe', 'SHA256SUMS']) assert.ok(job.includes(file));
  assert.match(job, /Get-FileHash/);
});

test('a Windows checkout must preserve input bytes and contain only the scoped workflow', async () => {
  const sources = sourcePaths();
  assert.deepEqual(sources.filter(file => file.startsWith('.github/')), ['.github/workflows/windows-private.yml']);
  assert.deepEqual(sources.filter(file => file.startsWith('tools/')), []);
  assert.match(await read('packaging/windows/private.gitattributes'), /^\* -text$/m);
  assert.match(await read('packaging/windows/private-inputs.mjs'), /check\('\.gitattributes', 'packaging\/windows\/private.gitattributes'\)/);
  assert.equal((await read('packaging/windows/Hosted.ps1')).includes('SLED_WINDOWS_POLICY_SHA256'), false);
});

test('the payload entry point can verify its stamp without reimporting itself via the inventory', async () => {
  const entry = await read('packaging/windows/payload.mjs');
  assert.equal(entry.includes('private-inputs.mjs'), false);
  assert.match(entry, /--locked-prebuilt[\s\S]+await checkPrebuilt\(stamp\)/);
  assert.match(entry, /else await checkNativePatches\(stamp\)/);
});

test('isolated input copy rejects path traversal, changed bytes and overwrites', async t => {
  const { copyInput } = await import('../../packaging/windows/private-inputs.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { sha256File } = await import('../scripts/lib.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'input-copy-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = join(folder, 'sample');
  await writeFile(source, 'source');
  const entry = { path: 'sample', name: 'inputs/sample', sha256: await sha256File(source) };
  const out = join(folder, 'isolated');
  for (const bad of ['../leak', 'a/../leak', '/absolute', 'x\\file', '.git/config', 'a/.git/config', 'c:stream']) {
    await assert.rejects(copyInput(folder, out, { ...entry, name: bad }), /Invalid path/);
    await assert.rejects(copyInput(folder, out, { ...entry, path: bad }), /Invalid path/);
  }
  await assert.rejects(copyInput(folder, out, { ...entry, sha256: 'a'.repeat(64) }), /Unapproved/);
  await copyInput(folder, out, entry);
  assert.equal(await readFile(join(out, entry.name), 'utf8'), 'source');
  await assert.rejects(copyInput(folder, out, entry), { code: 'EEXIST' });
});
