import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../src/config-store.ts';
import { createWindowsHost, request, needsConfirmation } from '../src/windows-launcher.ts';
import { scratchPaths, standInBrowser, writeGame } from './fixtures.ts';

async function port() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const value = (listener.address() as AddressInfo).port;
  listener.close();
  await once(listener, 'close');
  return value;
}

test('Windows solo uses the game origin with no worker or public link', async t => {
  const paths = await scratchPaths(t, 'solo');
  const gamePort = await port();
  const host = createWindowsHost(paths, join(paths.root, 'absent'), { gamePort });
  t.after(() => host.close());
  const { url } = await request(host, paths, { command: 'solo' });
  assert.equal(url, 'http://127.0.0.1:' + gamePort + '/solo');
  assert.equal((await fetch(url!)).status, 200);
  assert.equal(host.status().room, 'off');
  assert.equal(host.invitation(), null);
  await assert.rejects(request(host, paths, { command: 'public' }));
  await assert.rejects(request(host, paths, { command: 'join' }));
  await request(host, paths, { command: 'quit' });
  assert.ok(host.closed());
});

test('Windows validates the disc before saving and never opts into sharing', async t => {
  const paths = await scratchPaths(t, 'configure');
  const folder = await writeGame(join(paths.root, 'Гонки'));
  const host = createWindowsHost(paths, join(paths.root, 'absent'));
  t.after(() => host.close());
  const options = { progress: 'original', camera: false };
  await request(host, paths, { command: 'configure', folder, options });
  for (const bad of [{ folder: paths.root }, { folder: 'relative' }, { options: { ...options, extra: true } }])
    await assert.rejects(request(host, paths, { command: 'configure', folder, options, ...bad }));
  assert.deepEqual((await readConfig(paths)).config,
    { version: 1, gameFolder: folder, autoStart: false, discPolicy: 'local-only', roomOptions: options });
});

test('Windows uses the existing local room, when the tunnel program is missing', { skip: process.platform === 'win32' }, async t => {
  const paths = await scratchPaths(t, 'room');
  const gamePort = await port();
  const netplayPort = await port();
  const browser = await standInBrowser(paths.root, { netplayPort });
  const host = createWindowsHost(paths, browser.program, { gamePort, netplayPort });
  t.after(() => host.close());
  const folder = await writeGame(join(paths.root, 'game'));
  const configure = { command: 'configure', folder, options: { progress: 'all', camera: true } };
  await request(host, paths, configure);
  const started = await request(host, paths, { command: 'start' });
  assert.equal(started.room, 'open');
  assert.equal(started.url, undefined);
  assert.equal(host.status().tunnel, 'failed');
  assert.equal(started.connection?.tone, 'local');
  await assert.rejects(request(host, paths, { command: 'retry' }));
  await assert.rejects(request(host, paths, { command: 'invite' }));
  assert.equal(host.status().mirror, 'off');
  assert.equal(host.invitation(), null);
  await assert.rejects(request(host, paths, configure));
  await assert.rejects(request(host, paths, { command: 'start' }));
  const joined = await request(host, paths, { command: 'join' });
  assert.equal(new URL(joined.url!).origin, 'http://127.0.0.1:' + gamePort);
  assert.equal(new URL(joined.url!).hash, '');
  assert.match(new URL(joined.url!).pathname, /^\/join\/[a-f0-9]{32}$/);
  const redeem = (headers = {}) => fetch(joined.url!, { redirect: 'manual', headers });
  assert.equal((await redeem({ 'x-sled-gateway': '1' })).status, 404);
  assert.equal((await redeem({ 'sec-fetch-site': 'cross-site' })).status, 404);
  const redirect = await redeem();
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get('cache-control'), 'no-store');
  assert.equal(new URL(redirect.headers.get('location')!, joined.url).href, host.localInvitation());
  assert.equal((await redeem()).status, 404);
  const pending = await request(host, paths, { command: 'join' });
  assert.equal((await request(host, paths, { command: 'stop' })).room, 'off');
  assert.equal((await fetch(pending.url!, { redirect: 'manual' })).status, 404);
});

test('disconnecting active or reserved players and interrupting a restore require confirmation', () => {
  assert.equal(needsConfirmation('open', null), false);
  assert.equal(needsConfirmation('open', { connected: 1, reserved: 0 }), true);
  assert.equal(needsConfirmation('open', { connected: 0, reserved: 1 }), true);
  assert.equal(needsConfirmation('restoring', null), true);
});

test('only explicit confirmation stops an occupied room, including a returning profile', async t => {
  const paths = await scratchPaths(t, 'return');
  const service = createWindowsHost(paths, join(paths.root, 'absent'));
  t.after(() => service.close());
  for (const command of ['stop', 'quit']) {
    for (const players of [{ connected: 1, reserved: 0 }, { connected: 0, reserved: 1 }, null]) {
      const actions: string[] = [];
      const host = { ...service,
        status: () => ({ ...service.status(), players, room: players ? 'open' as const : 'restoring' as const }),
        localInvitation: () => 'http://127.0.0.1:8000/#private',
        stop: async () => { actions.push('stop'); }, close: async () => { actions.push('quit'); } };
      if (!players) assert.ok((await request(host, paths, { command: 'join' })).url);
      assert.equal((await request(host, paths, { command, force: 'true' })).confirm, true);
      assert.deepEqual(actions, []);
      assert.equal((await request(host, paths, { command, force: true })).confirm, false);
      assert.deepEqual(actions, [command]);
    }
  }
});

for (const shutdown of ['quit', 'parent exit']) {
  test('private UTF-8 pipe carries one reply per request and handles ' + shutdown, { timeout: 10000 }, async t => {
    const paths = await scratchPaths(t, 'pipe');
    const folder = await writeGame(join(paths.root, 'Моя игра'));
    const entry = fileURLToPath(new URL('../src/windows-launcher.ts', import.meta.url));
    const child = spawn(process.execPath, [entry], { env: { ...process.env, SLED_SERVER_HOME: paths.root,
      SLED_SERVER_RESOURCES: paths.resourceRoot, SLED_SERVER_CHROME: join(paths.root, 'absent') } });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    const done = once(child, 'close');
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const ask = async (value: object) => {
      child.stdin.write(JSON.stringify(value) + '\r\n');
      const line = await output.next();
      assert.ok(!line.done, 'server exited before replying');
      return JSON.parse(line.value);
    };
    assert.match((await ask({ command: 'invalid' })).error, /Unknown/);
    assert.equal((await ask({ command: 'configure', folder, options: { camera: false, progress: 'all' } })).folder, folder);
    const status = await ask({ command: 'status' });
    assert.equal(status.folder, folder);
    assert.equal(status.url, undefined);
    if (shutdown === 'quit') await ask({ command: 'quit' });
    else child.stdin.end();
    assert.deepEqual(await done, [0, null]);
  });
}

test('desktop status never includes the invitation and retry preserves the open game', async t => {
  const paths = await scratchPaths(t, 'online');
  const service = createWindowsHost(paths, join(paths.root, 'absent'));
  t.after(() => service.close());
  let tries = 0;
  const link = 'https://test.trycloudflare.com/access/secret#room';
  const host = { ...service, invitation: () => tries ? link : null,
    status: () => ({ ...service.status(), room: 'open' as const, ...(tries
      ? { state: 'online' as const, tunnel: 'online' as const }
      : { state: 'degraded' as const, tunnel: 'failed' as const, problem: { component: 'tunnel' as const, message: 'Timeout' } }) }),
    start: async () => { tries++; return service.status(); },
    stop: async () => { throw Error('Must not stop'); } };
  const failed = await request(host, paths, { command: 'status' });
  assert.equal(failed.connection?.retry, true);
  assert.equal(failed.problem, 'Timeout');
  await request(host, paths, { command: 'retry' });
  const ready = await request(host, paths, { command: 'status' });
  assert.equal(ready.connection?.tone, 'ready');
  assert.ok(!JSON.stringify(ready).includes('secret'));
  assert.equal((await request(host, paths, { command: 'invite' })).invitation, link);
  await assert.rejects(request(host, paths, { command: 'retry' }));
  assert.equal(tries, 1);
});
