import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { repoRoot } from '../scripts/lib.mjs';
import { RELEASE_WEB_FILES } from '../scripts/stage-resources.mjs';
import { files, markWindows, verifyDigest, pins } from '../../packaging/windows/payload.mjs';

const read = file => readFile(join(repoRoot, file), 'utf8');

test('Windows uses the release web allowlist and identical local host and netplay sources', async () => {
  const sources = files();
  assert.deepEqual(sources.filter(name => name.startsWith('web/')),
    RELEASE_WEB_FILES.filter(name => !name.startsWith('generated/')).map(name => 'web/' + name));
  assert.equal(new Set(sources).size, sources.length);
  assert.ok(sources.includes('server/src/windows-launcher.ts'));
  assert.ok(sources.includes('research/network/retroarch-relay.mjs'));
  for (const file of sources) {
    assert.doesNotMatch(file, /(\.\.|cloudflared|\.test\.|\.bin$|\.cue$|\.mcr$|\.sledsave$|\.exe$|^game\/|\.cache)/i);
    const text = await read(file);
    if (!/\.[mt]?js$|\.ts$/.test(file)) continue;
    for (const [, path] of text.matchAll(/(?:from |import )['"](\.[^'"]+)['"]/g)) {
      const resolved = new URL(path, 'file:///' + file).pathname.slice(1);
      assert.ok(sources.includes(resolved) || resolved === 'web/generated/enge-hardware.js', file + ' needs ' + resolved);
    }
  }
  assert.match(markWindows(await read('web/index.html')), /data-launcher="windows"/);
  assert.doesNotMatch(await read('web/app.js'), /'#copy-invite'\)\.hidden = .*'windows'/);
  assert.throws(() => markWindows('<html>'));
});

test('rejects altered, absent and malformed digests and keeps the audited native core', () => {
  assert.equal(pins['network-core.data'], '6f75cbc025ca4a3f99d63f55ba9d8dcfbcd4d63e49bae495e892583d564c5734');
  assert.equal(pins['enge-hardware.js'], 'e5c5b8c8bdf03c3c6678b7bc451d24421a37831b6c916b9a597adceba348d83b');
  for (const hash of Object.values(pins)) {
    verifyDigest('fixture', hash, hash);
    for (const bad of [undefined, '', hash.slice(1), 'x'.repeat(64), '0'.repeat(64)])
      assert.throws(() => verifyDigest('fixture', hash, bad));
  }
  assert.throws(() => verifyDigest('fixture', '', ''));
});

test('portable and installed layouts have distinct persistent data and no destructive uninstall step', async () => {
  const ui = await read('packaging/windows/Launcher.cs') + await read('packaging/windows/Host.cs');
  const setup = await read('packaging/windows/Setup.iss');
  assert.match(ui, /"portable\.flag"/);
  assert.match(ui, /SpecialFolder\.LocalApplicationData/);
  assert.match(ui, /--user-data-dir=/);
  assert.match(ui, /127\.0\.0\.1/);
  assert.match(ui, /url\.Fragment\.Length != 0/);
  assert.match(ui, /join\.Enabled = .*"restoring"/);
  const ask = ui.slice(ui.indexOf('public async Task<Reply> Ask'), ui.indexOf('static Uri GameAddress'));
  assert.match(ask, /pending\.IsCompleted/);
  assert.doesNotMatch(ask, /input\.Close\(/);
  assert.doesNotMatch(ui + setup, /cloudflared|https?:\/\/(?!127\.0\.0\.1)/i);
  assert.match(setup, /PrivilegesRequired=lowest/);
  assert.match(setup, /ArchitecturesAllowed=x64/);
  assert.match(setup, /Excludes: "portable\.flag"/);
  assert.doesNotMatch(setup, /\[UninstallDelete\]|\[InstallDelete\]/);
});

test('ws validation supports an empty root key and rejects changed provenance or bytes', async () => {
  const { verifyWs } = await import('../../packaging/windows/verify-ws.mjs');
  const lock = JSON.parse(await read('server/package-lock.json'));
  assert.ok(Object.hasOwn(lock.packages, ''));
  const entry = lock.packages['node_modules/ws'];
  const data = Buffer.from('synthetic archive');
  assert.throws(() => verifyWs(lock, entry.resolved, data));
  entry.integrity = 'sha512-' + createHash('sha512').update(data).digest('base64');
  verifyWs(lock, entry.resolved, data);
  assert.throws(() => verifyWs(lock, entry.resolved, Buffer.from('damaged')));
  assert.throws(() => verifyWs(lock, 'unapproved', data));
  entry.resolved = 'unapproved';
  assert.throws(() => verifyWs(lock, entry.resolved, data));
});

test('both desktop targets reject a changed tunnel executable before writing it', async () => {
  const { stageTunnel } = await import('../../packaging/windows/payload.mjs');
  for (const [platform, file] of [['win32', 'cloudflared-windows-amd64.exe'], ['linux', 'cloudflared-linux-amd64']]) {
    await assert.rejects(stageTunnel('unused', platform, async url => {
      assert.equal(url, 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/' + file);
      return new Response('invalid');
    }), /Unapproved SHA-256/);
  }
});

test('the packaged four-profile check serves every module that its netplay client imports', async () => {
  const source = await readFile(join(repoRoot, 'packaging/windows/profiles.mjs'), 'utf8');
  const list = /for \(const name of \[([^\]]+)\]\) \{\s*const path = 'web\/'/.exec(source)[1];
  const served = new Set([...list.matchAll(/'([^']+)'/g)].map(([, name]) => name + '.js'));
  for (const name of served) {
    const text = await readFile(join(repoRoot, 'web', name), 'utf8');
    for (const [, module] of text.matchAll(/^(?:import|export)\b[^'"\n]*from '\.\/([^']+)'/gm)) assert.ok(served.has(module), `${name} imports ${module}`);
  }
});
