// Explicit release check. Only synthetic session info and a disposable relay
// are reachable through this tunnel. Never print its address or credentials.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createPublicGateway, createRetroArchRelay } from '../src/network.ts';
import { shippedTunnelProgram } from '../src/host-service.ts';
import { createTunnel } from '../src/tunnel.ts';
import { publicProbe } from '../src/tunnel-probe.ts';

const hex = n => randomBytes(n).toString('hex');
const accessToken = hex(24);
const session = { room: hex(12), token: hex(32), identity: hex(32) };
const upstream = createServer((_, res) => res.end('{"synthetic":true}'));
const sockets = [];
let relay, gateway, tunnel;
const signal = AbortSignal.timeout(240000);
const wait = (socket, event) => once(socket, event, { signal });
async function connect(origin, role, fields = {}) {
  const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/netplay', {
    origin, headers: { cookie: 'sled_access=' + accessToken }, handshakeTimeout: 15000,
  });
  sockets.push(socket);
  socket.on('error', () => socket.terminate());
  await wait(socket, 'open');
  socket.send(JSON.stringify({ ...session, role, ...fields }));
  return socket;
}

try {
  upstream.listen(0, '127.0.0.1');
  await wait(upstream, 'listening');
  const port = upstream.address().port;
  relay = createRetroArchRelay({ port: 0, origins: ['http://127.0.0.1:' + port] });
  await wait(relay, 'listening');
  gateway = createPublicGateway({ upstream: port, port: 0, netplay: relay.address().port, relay: relay.address().port,
    accessToken, assetPaths: new Set(['/session-info']) });
  await wait(gateway, 'listening');
  const local = 'http://127.0.0.1:' + gateway.address().port;
  const host = await connect(local, 'host');
  assert.equal(JSON.parse((await wait(host, 'message'))[0]).slot, 0);

  // Exercise automatic and manual retry without opening extra public tunnels.
  const binary = shippedTunnelProgram({ resourceRoot: resolve(process.argv[2]) });
  let attempts = 0;
  const command = { command: binary + '.missing', args: [] };
  tunnel = createTunnel({ name: 'release', command, port: gateway.address().port,
    protocol: 'auto', homeRoot: tmpdir(), probe: publicProbe(accessToken), log: console.log,
    timing: { restartDelaysMs: [500] },
    onChange() { if (tunnel.state() === 'retrying') attempts++; },
  });
  tunnel.start();
  while (tunnel.state() !== 'failed') await delay(100, undefined, { signal });
  assert.equal(attempts, 1);
  command.command = binary;
  tunnel.start();
  while (!tunnel.origin()) {
    if (tunnel.state() === 'failed') throw new Error(tunnel.failure());
    await delay(200, undefined, { signal });
  }
  assert.equal(host.readyState, WebSocket.OPEN);
  const incoming = wait(host, 'message');
  const guest = await connect(tunnel.origin(), 'guest');
  const ready = wait(guest, 'message');
  const stream = await connect(local, 'accept', { ticket: String((await incoming)[0]) });
  assert.equal(JSON.parse((await ready)[0]).slot, 1);
  const packet = randomBytes(32);
  const received = wait(guest, 'message');
  stream.send(packet);
  assert.deepEqual((await received)[0], packet);
  console.log(process.platform, process.arch, 'HTTPS, WSS, guest seat and binary delivery passed');
} catch (error) {
  console.error('Tunnel check failed', error.code ?? error.name, tunnel?.state(), tunnel?.failure());
  process.exitCode = 1;
} finally {
  for (const socket of sockets) socket.terminate();
  await tunnel?.stop();
  gateway?.close();
  for (const socket of relay?.clients ?? []) socket.terminate();
  relay?.close();
  upstream.close();
}
