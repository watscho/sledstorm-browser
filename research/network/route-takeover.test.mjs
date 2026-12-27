import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { createPublicGateway } from './public-server.mjs';
import { mirrorNetplayDownlink } from '../../web/netplay-downlink.js';
import { leftCode, retryCode, sequencePacket } from '../../web/netplay-wire.js';

const access = 'a'.repeat(48);
const key = 'b'.repeat(48);
const synchronized = '{"type":"synchronized"}';
const ready = '{"type":"ready","slot":0}';
const pad = value => Uint8Array.of(value);

/** Collects what a socket receives, so that nothing is missed between two awaits. */
function record(socket) {
  const log = { texts: [], packets: [], closed: undefined };
  socket.on('message', (data, binary) => {
    if (binary) log.packets.push(data);
    else log.texts.push(data.toString());
  });
  socket.on('close', (code, reason) => { log.closed = [code, reason.toString()]; });
  socket.on('error', () => {});
  return log;
}

async function until(condition, what) {
  const end = performance.now() + 2000;
  while (!condition()) {
    if (performance.now() > end) assert.fail(`Timed out: ${what}`);
    await delay(2);
  }
}

/** A gateway between a stand-in for the room and one guest with both mirrors. */
async function room(t, { sync = true, ...options } = {}) {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  const gateway = createPublicGateway({ port: 0, mirrorPort: 0, netplay: relay.address().port, accessToken: access, ...options });
  await Promise.all([once(gateway, 'listening'), once(gateway.mirrorServer, 'listening')]);
  const main = `127.0.0.1:${gateway.address().port}`;
  const backup = `127.0.0.1:${gateway.mirrorServer.address().port}`;
  const origin = `https://${main}`;
  const sockets = [];
  const connect = (route, { address = main, headers = {}, query = `duplex=${key}` } = {}) => {
    const socket = new WebSocket(`ws://${address}${route}?${query}`, { headers: { origin,
      ...(address === main ? { cookie: `sled_access=${access}` } : { 'x-forwarded-proto': 'https' }), ...headers } });
    sockets.push(socket);
    return Object.assign(socket, { log: record(socket) });
  };
  t.after(() => {
    for (const socket of [...sockets, ...relay.clients]) socket.terminate();
    gateway.close();
    relay.close();
  });
  const accepted = once(relay, 'connection');
  const primary = connect('/netplay');
  await once(primary, 'open');
  const [upstream] = await accepted;
  upstream.log = record(upstream);
  upstream.send(ready);
  await until(() => primary.log.texts.length, 'ready');
  const separate = connect('/netplay-mirror', { address: backup });
  const fallback = connect('/netplay-mirror');
  await Promise.all([once(separate, 'open'), once(fallback, 'open')]);
  if (sync) {
    primary.send(synchronized);
    await until(() => upstream.log.texts.length, 'synchronized');
  }
  const resume = async (next, place = { address: backup }) => {
    const socket = connect('/netplay-resume', place);
    await once(socket, 'open');
    socket.send(JSON.stringify({ type: 'resume', next }));
    return socket;
  };
  const refused = async socket => assert.match(String((await once(socket, 'error'))[0]), /403/);
  return { gateway, relay, main, backup, origin, primary, separate, fallback, upstream, connect, resume, refused };
}

test('a guest whose main connection is lost plays on through the mirrors and resumes without a gap', { timeout: 6000 }, async t => {
  const { primary, separate, fallback, upstream, resume, refused, connect, backup } = await room(t);
  primary.send(sequencePacket(0, pad(10)));
  upstream.send(pad(20));
  await until(() => upstream.log.packets.length === 1 && separate.log.packets.length === 1 && primary.log.packets.length === 1, 'play');

  primary.terminate();
  await until(() => separate.log.texts.length && fallback.log.texts.length, 'the news on both mirrors');
  assert.deepEqual([separate.log.texts, fallback.log.texts], Array(2).fill(['{"type":"main-lost","connection":0}']));
  assert.equal(upstream.log.closed, undefined);

  // Pads flow on in both directions. A large packet has to wait for the next main connection.
  separate.send(sequencePacket(1, pad(11)));
  upstream.send(pad(21));
  upstream.send(new Uint8Array(600).fill(22));
  upstream.send(pad(23));
  upstream.send('{"type":"roster","seats":[1]}');
  upstream.send('{"type":"ownership","owner":true}');
  upstream.send('{"type":"roster","seats":[2]}');
  await until(() => separate.log.packets.length === 3 && upstream.log.packets.length === 2, 'play on the mirrors');
  assert.deepEqual(separate.log.packets.map(data => [data.readUInt32BE(0), data[4]]), [[0, 20], [1, 21], [3, 23]]);

  const next = await resume(2);
  await until(() => next.log.packets.length === 2 && next.log.texts.length === 3, 'the missing packets');
  assert.deepEqual(next.log.texts, ['{"type":"resumed","next":2,"connection":1}',
    '{"type":"roster","seats":[2]}', '{"type":"ownership","owner":true}']);
  assert.deepEqual(next.log.packets.map(data => [data.readUInt32BE(0), data[4], data.length]), [[2, 22, 604], [3, 23, 5]]);

  next.send(sequencePacket(2, new Uint8Array(700).fill(12)));
  next.send(sequencePacket(3, pad(13)));
  upstream.send(pad(24));
  await until(() => upstream.log.packets.length === 4 && next.log.packets.length === 3 && fallback.log.packets.length === 4, 'normal play');
  assert.deepEqual(upstream.log.packets.map(data => data[0]), [10, 11, 12, 13]);

  // The next main connection is held in the same way.
  next.terminate();
  await until(() => separate.log.texts.length === 2, 'the second loss');
  assert.equal(separate.log.texts[1], '{"type":"main-lost","connection":1}');
  const last = await resume(5);
  await until(() => last.log.texts.length === 3, 'the second resume');
  assert.equal(last.log.texts[0], '{"type":"resumed","next":4,"connection":2}');

  // Leaving on purpose ends the place at once.
  last.close();
  await until(() => upstream.log.closed && separate.log.closed && fallback.log.closed, 'the end');
  await refused(connect('/netplay-resume', { address: backup }));
});

test('a resume replaces a main connection that the host still believes to be alive', { timeout: 6000 }, async t => {
  const { gateway, main, primary, separate, upstream, resume } = await room(t, { pingMs: 20 });
  upstream.send(pad(20));
  await until(() => primary.log.packets.length === 1, 'play');
  const next = await resume(0);
  await until(() => next.log.packets.length === 1 && primary.log.closed, 'the switch');
  assert.deepEqual(next.log.texts, ['{"type":"resumed","next":0,"connection":1}']);
  assert.equal(primary.log.closed[0], 1006);
  assert.deepEqual(separate.log.texts, [], 'nothing was lost from the page\'s point of view');
  next.send(sequencePacket(0, pad(10)));
  upstream.send(pad(21));
  await until(() => upstream.log.packets.length === 1 && next.log.packets.length === 2, 'play');
  await delay(60);
  const report = await (await fetch(`http://${main}/netplay-stats?duplex=${key}`, { headers: { cookie: `sled_access=${access}` } })).json();
  assert.equal(report.routes.primary.open, true);
  assert.equal(report.routes.primary.opened, 2);
  assert.equal(upstream.log.closed, undefined);
  assert.equal(gateway.listening, true);
});

test('a place is given up without a route, and without a main connection in time', { timeout: 6000 }, async t => {
  const dark = await room(t, { unreachableMs: 80, holdMs: 5000 });
  dark.primary.terminate();
  await delay(120);
  assert.equal(dark.upstream.log.closed, undefined, 'an open mirror keeps the place');
  dark.separate.terminate();
  dark.fallback.terminate();
  await delay(40);
  assert.equal(dark.upstream.log.closed, undefined);
  // A mirror that returns in time keeps the place as well, and hears what it missed.
  const back = dark.connect('/netplay-mirror', { address: dark.backup });
  await until(() => back.log.texts.length, 'the news');
  assert.equal(back.log.texts[0], '{"type":"main-lost","connection":0}');
  await delay(120);
  assert.equal(dark.upstream.log.closed, undefined);
  back.terminate();
  await until(() => dark.upstream.log.closed, 'the end without a route');

  const waiting = await room(t, { unreachableMs: 5000, holdMs: 80 });
  waiting.primary.terminate();
  await until(() => waiting.upstream.log.closed && waiting.separate.log.closed, 'the end without a main connection');
});

test('a guest who came back in time stays after both limits', { timeout: 6000 }, async t => {
  const { primary, separate, fallback, upstream, resume } = await room(t, { unreachableMs: 80, holdMs: 80 });
  primary.terminate();
  await until(() => separate.log.texts.length, 'the hold');
  const next = await resume(0);
  await until(() => next.log.texts.length, 'the resume');
  separate.terminate();
  fallback.close(1001);
  await delay(200);
  assert.deepEqual([upstream.log.closed, next.log.closed], [undefined, undefined]);
});

test('a resume that never asks for the place is ended', { timeout: 6000 }, async t => {
  const { main, primary, upstream, connect } = await room(t, { unreachableMs: 80 });
  const silent = connect('/netplay-resume', { address: main });
  await once(silent, 'open');
  await until(() => silent.log.closed, 'the end');
  assert.deepEqual([primary.log.closed, upstream.log.closed], [undefined, undefined]);
});

test('a proxy that restarts is no closed tab', { timeout: 6000 }, async t => {
  const { primary, separate, fallback, upstream, resume } = await room(t);
  const restart = [1001, 'CloudFlare WebSocket proxy restarting'];
  primary.close(...restart);
  await until(() => separate.log.texts.length && fallback.log.texts.length, 'the hold');
  fallback.close(...restart);
  await until(() => fallback.log.closed, 'the mirror\'s end');
  await delay(30);
  assert.equal(upstream.log.closed, undefined);
  const next = await resume(0);
  await until(() => next.log.texts.length, 'the resume');

  const tab = await room(t);
  tab.primary.close(1001);
  await until(() => tab.upstream.log.closed, 'the end after a closed tab');
});

test('packets on the main connection have to be in order', { timeout: 6000 }, async t => {
  const { primary, separate, upstream } = await room(t);
  separate.send(sequencePacket(600, pad(1)));
  await delay(30);
  assert.deepEqual([separate.log.closed, upstream.log.closed], [undefined, undefined], 'a mirror leaves it out');
  primary.send(sequencePacket(600, pad(1)));
  await until(() => upstream.log.closed, 'the end');
});

test('a page that gives up one connection keeps its place, and one that leaves does not', { timeout: 6000 }, async t => {
  const { primary, separate, fallback, upstream, resume } = await room(t);
  primary.close(retryCode);
  await until(() => separate.log.texts.length, 'the hold');
  // The gateway accepted this one, but the page did not wait for the answer.
  const unheard = await resume(0);
  await until(() => unheard.log.texts.length, 'the answer');
  unheard.close(retryCode);
  await until(() => separate.log.texts.length === 2, 'the second hold');
  fallback.close();
  await delay(30);
  assert.equal(upstream.log.closed, undefined, 'a mirror that the page replaced is not a player who left');
  separate.close(leftCode);
  await until(() => upstream.log.closed, 'the end');

  const tab = await room(t);
  tab.primary.terminate();
  await until(() => tab.separate.log.texts.length, 'the hold');
  // A browser closes the mirrors of a closed tab with 1001, even when the main close did not get through.
  tab.separate.close(1001);
  await until(() => tab.upstream.log.closed, 'the end after a closed tab');

  const quick = await room(t);
  quick.separate.close(leftCode);
  await until(() => quick.upstream.log.closed, 'the end when the main close is still on its way');
});

test('a room that ends while a place is held tells the guest why', { timeout: 6000 }, async t => {
  const { primary, separate, fallback, upstream, refused, connect, backup } = await room(t);
  primary.terminate();
  await until(() => separate.log.texts.length, 'the hold');
  upstream.close(1000, 'Saved game loaded');
  await until(() => separate.log.closed && fallback.log.closed, 'the end');
  assert.deepEqual([separate.log.closed, fallback.log.closed], Array(2).fill([1000, 'Saved game loaded']));
  await refused(connect('/netplay-resume', { address: backup }));
});

test('a guest hears the end of its room as before while its main connection is open', { timeout: 6000 }, async t => {
  for (const [end, expected] of [[upstream => upstream.close(1000, 'Room expired'), [1000, 'Room expired']],
    [upstream => upstream.close(), [1000, '']], [upstream => upstream.terminate(), [1005, '']]]) {
    const { primary, upstream } = await room(t);
    end(upstream);
    await until(() => primary.log.closed, 'the end');
    assert.deepEqual(primary.log.closed, expected);
  }
});

test('a guest that misses a packet that is gone leaves the room', { timeout: 6000 }, async t => {
  const { primary, separate, upstream, resume } = await room(t);
  for (let i = 0; i < 2100; i++) upstream.send(pad(1));
  await until(() => primary.log.packets.length === 2100, 'play');
  primary.terminate();
  await until(() => separate.log.texts.length, 'the hold');
  const late = await resume(10);
  await until(() => late.log.closed && upstream.log.closed, 'the end');
  assert.deepEqual([late.log.closed, late.log.texts], [[1008, ''], []]);
});

test('only the guest itself can resume, and only after it was synchronized', { timeout: 6000 }, async t => {
  const early = await room(t, { sync: false });
  await early.refused(early.connect('/netplay-resume', { address: early.backup }));
  early.primary.terminate();
  await until(() => early.upstream.log.closed, 'a guest that still loads is not held');

  const { backup, primary, separate, upstream, connect, refused, resume } = await room(t);
  for (const headers of [{ origin: 'https://other.invalid' }, { 'x-forwarded-proto': 'http' }])
    await refused(connect('/netplay-resume', { address: backup, headers }));
  for (const headers of [{ origin: 'https://other.invalid' }, { cookie: '' }])
    await refused(connect('/netplay-resume', { headers }));
  for (const query of [`duplex=${'c'.repeat(48)}`, `downlink=${key}`, `duplex=${key}&x=1`]) {
    await refused(connect('/netplay-resume', { address: backup, query }));
    await refused(connect('/netplay-resume', { query }));
  }
  // A connection that says something else is closed, and nothing changes for the guest.
  for (const message of ['{"type":"resume"}', '{"type":"resume","next":-1}', '{"type":"resume","next":4294967296}', pad(1)]) {
    const wrong = connect('/netplay-resume');
    await once(wrong, 'open');
    wrong.send(message);
    await until(() => wrong.log.closed, String(message));
    assert.equal(wrong.log.closed[0], 1008);
  }
  assert.deepEqual([primary.log.closed, upstream.log.closed, separate.log.texts.length], [undefined, undefined, 0]);
  // The main address works as well, with the cookie.
  const next = await resume(0, {});
  await until(() => next.log.texts.length, 'the resume');
});

test('a gateway that stops does not keep a held place', { timeout: 6000 }, async t => {
  const { gateway, primary, separate, fallback, upstream } = await room(t);
  primary.terminate();
  await until(() => separate.log.texts.length, 'the hold');
  separate.terminate();
  fallback.terminate();
  await delay(20);
  gateway.close();
  await until(() => upstream.log.closed, 'the end');
});

/** A stand-in for one tunnel. While it is frozen both ends believe that their connections are alive. */
async function tunnel(t, target) {
  const pairs = new Set();
  let down = false;
  const server = net.createServer(inner => {
    if (down) { inner.destroy(); return; }
    const outer = net.connect(target, '127.0.0.1');
    pairs.add([inner, outer]);
    for (const [from, to] of [[inner, outer], [outer, inner]]) {
      from.on('data', data => to.write(data));
      from.on('error', () => {});
      from.on('close', () => to.destroy());
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); for (const socket of [...pairs].flat()) socket.destroy(); });
  const live = () => [...pairs].flat().filter(socket => !socket.destroyed);
  return {
    port: server.address().port,
    freeze: () => { for (const socket of live()) socket.pause(); },
    thaw: () => { for (const socket of live()) socket.resume(); },
    /** Ends every connection on the given side only, or on both. */
    cut: side => { for (const pair of pairs) (side === undefined ? pair : [pair[side]]).forEach(socket => socket.destroy()); },
    close: () => { down = true; },
    open: () => { down = false; },
  };
}

test('the page and the gateway lose no packet while routes freeze, break and return', { timeout: 20_000 }, async t => {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  const gateway = createPublicGateway({ port: 0, mirrorPort: 0, netplay: relay.address().port, accessToken: access, maxPayload: 1024 * 1024 });
  await Promise.all([once(gateway, 'listening'), once(gateway.mirrorServer, 'listening')]);
  const main = await tunnel(t, gateway.address().port);
  const backup = await tunnel(t, gateway.mirrorServer.address().port);
  const sockets = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class extends WebSocket {
    constructor(url) {
      super(url, { headers: { origin: `https://127.0.0.1:${main.port}`, host: `127.0.0.1:${main.port}`,
        cookie: `sled_access=${access}`, 'x-forwarded-proto': 'https' } });
      // A browser needs no listener for this.
      this.on('error', () => {});
      sockets.push(this);
    }
  };
  let pads;
  t.after(() => {
    clearInterval(pads);
    globalThis.WebSocket = Original;
    for (const socket of [...sockets, ...relay.clients]) socket.terminate();
    gateway.close();
    relay.close();
  });
  const accepted = once(relay, 'connection');
  const primary = new globalThis.WebSocket(`ws://127.0.0.1:${main.port}/netplay?duplex=${key}`);
  await once(primary, 'open');
  const [upstream] = await accepted;
  const ready = once(primary, 'message');
  upstream.send('{"type":"ready","slot":0}');
  await ready;
  const { stream, startMirror } = mirrorNetplayDownlink(primary, `ws://127.0.0.1:${main.port}/netplay-mirror?duplex=${key}`, {
    duplex: true, separateUrl: `ws://127.0.0.1:${backup.port}/netplay-mirror?duplex=${key}` });
  let closed;
  stream.addEventListener('close', event => { closed = [event.code, event.reason]; });
  const up = [], down = [];
  let longest = 0, heard;
  upstream.on('message', (data, binary) => { if (binary) up.push(data.readUInt32BE(0)); });
  upstream.on('close', () => { closed ??= 'the room lost its guest'; });
  stream.onmessage = ({ data }) => {
    const time = performance.now();
    if (heard) longest = Math.max(longest, time - heard);
    heard = time;
    down.push(new DataView(data).getUint32(0));
  };
  stream.send(new Uint8Array(4));
  stream.send('{"type":"synchronized"}');
  startMirror();
  // Some packets are too large for a mirror, as a state for a player who joins is.
  let count = 1;
  upstream.send(Buffer.alloc(4));
  pads = setInterval(() => {
    const data = Buffer.alloc(count % 50 ? 12 : 3000);
    data.writeUInt32BE(count);
    upstream.send(data);
    stream.send(new Uint8Array(data));
    count++;
  }, 5);
  const settle = async () => {
    const target = count + 20;
    await until(() => closed || (up.length >= target && down.length >= target), 'the game goes on');
    assert.equal(closed, undefined);
  };
  await settle();
  longest = 0;
  // The host's end and the page's end of the main route break together, then one before the other.
  main.cut();
  await settle();
  assert.ok(longest < 250, `the longest gap was ${Math.round(longest)} ms`);
  for (let round = 0; round < 3; round++) {
    // The page is on the backup route by now. It moves back and forth.
    backup.cut(0);
    await settle();
    main.freeze();
    await delay(100);
    main.cut(1);
    main.thaw();
    await settle();
    main.cut(0);
    backup.freeze();
    await delay(60);
    backup.cut();
    await settle();
  }
  // Both routes are gone for a second.
  main.close();
  backup.close();
  main.cut();
  backup.cut();
  await delay(1000);
  assert.equal(closed, undefined);
  backup.open();
  await settle();
  clearInterval(pads);
  await until(() => up.length === count && down.length === count, 'the last packets');
  assert.deepEqual(up, Array.from({ length: count }, (_, index) => index));
  assert.deepEqual(down, up);
  stream.close();
  await until(() => closed, 'the end');
});
