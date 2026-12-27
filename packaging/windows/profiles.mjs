// CI only. Serve the selected installed client's modules on loopback. The
// synthetic worker speaks the relay protocol and never executes a game.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const random = size => randomBytes(size).toString('hex');
const fromRoot = (root, path) => pathToFileURL(join(root, path));

export async function exerciseProfiles(root, launch, { webPort = 8000, relayPort = 8006 } = {}) {
  const source = fromRoot(root, 'research/network/retroarch-relay.mjs');
  const { createRetroArchRelay } = await import(source);
  const { WebSocket, WebSocketServer } = createRequire(source)('ws');
  const modules = new Map([['/profile-client.mjs', await readFile(new URL('./profile-client.mjs', import.meta.url))]]);
  for (const name of ['retroarch-netplay', 'controls', 'netplay-downlink', 'netplay-routes', 'netplay-wire',
    'room-identity', 'room-restore', 'save-file', 'core-state']) {
    const path = 'web/' + name + '.js';
    modules.set('/' + path, await readFile(join(root, path)));
  }
  const page = createServer((request, response) => {
    if (request.url === '/') {
      response.setHeader('Content-Type', 'text/html');
      response.end('<script type="module">import {startProfile} from "/profile-client.mjs";startProfile(window.sledDedicatedWorker)</script>');
    } else if (modules.has(request.url)) {
      response.setHeader('Content-Type', 'text/javascript');
      response.end(modules.get(request.url));
    } else response.writeHead(404).end();
  });
  page.listen(webPort, '127.0.0.1');
  await once(page, 'listening');
  const origin = 'http://127.0.0.1:' + page.address().port;
  const control = new WebSocketServer({ server: page, maxPayload: 2048, verifyClient: info => info.origin === origin });
  const commands = new Map();
  control.on('connection', (ws, request) => {
    const session = commands.get(request.url);
    if (!session) return ws.close();
    commands.delete(request.url);
    session.resolve(ws);
  });
  const invitation = { room: random(12), token: random(32) };
  const identity = random(32), saves = 'synthetic-only';
  const lifetime = new AbortController();
  const processes = [], snapshots = [], sockets = [];
  let worker, endpoint;
  const failed = Promise.withResolvers();
  const deadline = setTimeout(() => failed.reject(new Error('Profile check timed out')), 120000);
  function open(fields) {
    const socket = new WebSocket(endpoint, { origin });
    sockets.push(socket);
    socket.on('error', failed.reject);
    socket.on('open', () => socket.send(JSON.stringify({ room: invitation.room, ...fields })));
    return socket;
  }
  const relay = createRetroArchRelay({ port: relayPort, origins: [origin], ownsRooms: true,
    startDedicated({ workerKey, snapshot }, signal) {
      snapshots.push(snapshot);
      const current = worker = open({ role: 'worker', token: workerKey });
      current.on('message', data => {
        if (String(data).startsWith('{')) current.send('listening');
        else open({ role: 'accept', ticket: String(data) });
      });
      signal.addEventListener('abort', () => current.close(), { once: true });
      return { exited: once(current, 'close') };
    },
  });
  async function check() {
    await once(relay, 'listening');
    endpoint = 'ws://127.0.0.1:' + relay.address().port + '/';
    const handle = relay.createRoom({ ...invitation, identity, saves, progress: 'all', camera: true, nativeCamera: true });
    await handle.ready;
    async function waitFor(label, condition) {
      for (let count = 0; count < 300; count++) {
        lifetime.signal.throwIfAborted();
        if (condition(handle.status())) return;
        await delay(20);
      }
      throw new Error('Timed out waiting for ' + label);
    }
    const connected = n => waitFor(n + ' synchronized seats', s => s.players === n &&
      s.seats.filter(seat => seat.status === 'connected').length === n);
    const clients = [], initial = [];
    for (let i = 0; i < 4; i++) {
      const session = Promise.withResolvers(), id = random(16);
      commands.set('/commands/' + id, session);
      const task = await launch({ id, invitation, identity, saves, origin, endpoint }, lifetime.signal);
      processes.push(task.exited);
      task.exited.then(() => {
        if (!lifetime.signal.aborted) failed.reject(new Error('Profile closed before verification'));
      }, failed.reject);
      const ws = await session.promise;
      async function send(action) {
        const response = once(ws, 'message');
        ws.send(action);
        const [bytes] = await response;
        const result = JSON.parse(String(bytes));
        assert.notEqual(result, 'failed', 'Profile ' + i + ' failed ' + action);
        return result;
      }
      clients.push(send);
      const ready = await send('join');
      assert.equal(ready.slot, i);
      initial.push(ready);
      await connected(i + 1);
    }
    assert.equal(new Set(initial.map(r => r.fingerprint)).size, 4);
    assert.equal(await clients[0]('restore'), 'blocked');
    assert.equal(snapshots.length, 1);
    worker.send('race');
    await waitFor('race', s => s.racing);
    for (const [slot, send] of clients.entries()) {
      await send('leave');
      await waitFor('reserved seat ' + slot, s => s.racing && s.players === 3 &&
        s.seats.every(seat => seat.status === (seat.slot === slot ? 'reserved' : 'connected')));
      assert.deepEqual(await send('join'), initial[slot], 'Controller changed during reconnect');
      await connected(4);
    }
    worker.send('lobby');
    await waitFor('lobby', s => !s.racing);
    for (const leave of clients.slice(1)) await leave('leave');
    await connected(1);
    assert.equal(await clients[0]('restore'), 'restored');
    const expected = Buffer.alloc(4456472);
    expected.write('RASTATE');
    expected.write('STv4 PCSXra f29871d', 16);
    expected.writeUInt32LE(1, 0x29934d);
    expected[512] = 73;
    assert.equal(snapshots.length, 2);
    assert.ok(expected.equals(Buffer.from(snapshots[1], 'base64')), 'Restore changed the snapshot');
    assert.deepEqual(await clients[0]('join'), initial[0], 'Restore changed the controller');
    await connected(1);
    assert.equal(handle.status().restoring, false);
    return { seats: 4, rejoined: 4, blocked: true, restored: true };
  }
  try {
    return await Promise.race([check(), failed.promise]);
  } finally {
    clearTimeout(deadline);
    lifetime.abort();
    relay.stopDedicated();
    for (const ws of [...sockets, ...control.clients, ...relay.clients]) ws.terminate();
    control.close();
    relay.close();
    page.close();
    page.closeAllConnections();
    await Promise.allSettled(processes);
  }
}

if (import.meta.main) {
  if (process.platform !== 'win32') throw new Error('Windows CI only');
  const [root, edge, work, layout] = process.argv.slice(2);
  const { launchDedicatedRuntime } = await import(fromRoot(root, 'research/network/dedicated-runtime.mjs'));
  const { WORKER_SWITCHES } = await import(fromRoot(root, 'server/src/dedicated.ts'));
  const result = await exerciseProfiles(root, (config, signal) =>
    launchDedicatedRuntime(edge, config, signal, { url: config.origin + '/', args: WORKER_SWITCHES, profileRoot: work }));
  await writeFile(join(work, layout + '-profiles.json'), JSON.stringify(result), { flag: 'wx' });
  console.log(layout + ': four Edge profiles, four seat returns, multiplayer refusal and exact solo restore passed');
}
