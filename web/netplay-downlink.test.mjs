import assert from 'node:assert/strict';
import test from 'node:test';
import { mirrorNetplayDownlink } from './netplay-downlink.js';
import { leftCode, retryCode, sequencePacket } from './netplay-wire.js';

test('Netplay keeps the stream ordered through fallback and mirror recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  class Socket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = Socket.OPEN;
    bufferedAmount = 0;
    sent = [];
    open() { this.readyState = Socket.OPEN; this.dispatchEvent(new Event('open')); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    receive(sequence, value) {
      const data = new ArrayBuffer(5);
      new DataView(data).setUint32(0, sequence);
      new Uint8Array(data)[4] = value;
      this.dispatchEvent(new MessageEvent('message', { data }));
    }
  }
  let mirror;
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class extends Socket {
    constructor(url) { super(); this.url = url; this.readyState = Socket.CONNECTING; mirror = this; }
  };
  try {
    const primary = new Socket();
    const delivery = mirrorNetplayDownlink(primary, 'wss://test.invalid/netplay-mirror');
    assert.equal(delivery.stream.readyState, delivery.stream.OPEN);
    const received = [];
    delivery.stream.onmessage = ({ data }) => received.push(new Uint8Array(data)[0]);
    primary.receive(0, 10);
    delivery.startMirror();
    mirror.open();
    mirror.receive(2, 12);
    assert.deepEqual(received, [10]);
    mirror.receive(1, 11);
    assert.deepEqual(received, [10, 11, 12]);
    primary.receive(1, 11);
    primary.receive(2, 12);
    mirror.close();
    primary.receive(3, 13);
    assert.deepEqual(received, [10, 11, 12, 13]);
    delivery.stream.send('input');
    assert.deepEqual(primary.sent, ['input']);
    assert.deepEqual(mirror.sent, []);
    delivery.stream.close();
    assert.equal(primary.readyState, 3);
    assert.equal(mirror.readyState, 3);

    const duplexPrimary = new Socket();
    const duplex = mirrorNetplayDownlink(duplexPrimary, 'wss://test.invalid/netplay-mirror', {
      duplex: true, separateUrl: 'wss://backup.invalid/netplay-mirror',
      discoverMirror: async () => 'wss://replacement.invalid/netplay-mirror',
    });
    duplex.startMirror();
    const backup = mirror;
    backup.open();
    duplex.stream.send(Uint8Array.of(20));
    assert.deepEqual(duplexPrimary.sent, [Uint8Array.of(0, 0, 0, 0, 20)]);
    assert.deepEqual(backup.sent, duplexPrimary.sent);
    backup.close();
    assert.notEqual(mirror, backup);
    const fallback = mirror;
    fallback.open();
    duplex.stream.send(new Uint8Array(513));
    assert.equal(duplexPrimary.sent.length, 2);
    assert.equal(mirror.sent.length, 0);
    duplex.stream.send(Uint8Array.of(22));
    assert.deepEqual(fallback.sent, [Uint8Array.of(0, 0, 0, 2, 22)]);
    t.mock.timers.tick(3000);
    await Promise.resolve();
    assert.match(mirror.url, /replacement/);
    assert.equal(fallback.readyState, Socket.OPEN);
    duplex.stream.send(Uint8Array.of(23));
    assert.equal(fallback.sent.length, 2);
    const replacementPackets = [];
    duplex.stream.onmessage = ({ data }) => replacementPackets.push(new Uint8Array(data)[0]);
    duplexPrimary.receive(0, 30);
    duplexPrimary.receive(2, 32);
    mirror.open();
    mirror.receive(2, 32);
    assert.equal(fallback.readyState, Socket.OPEN);
    assert.deepEqual(replacementPackets, [30]);
    duplex.stream.send(Uint8Array.of(24));
    assert.deepEqual(fallback.sent.at(-1), Uint8Array.of(0, 0, 0, 4, 24));
    assert.deepEqual(mirror.sent, [fallback.sent.at(-1)]);
    fallback.receive(1, 31);
    assert.deepEqual(replacementPackets, [30, 31, 32]);
    assert.equal(fallback.readyState, Socket.CLOSED);
    duplex.stream.send(Uint8Array.of(25));
    assert.deepEqual(mirror.sent, [Uint8Array.of(0, 0, 0, 4, 24), Uint8Array.of(0, 0, 0, 5, 25)]);
    duplex.stream.close();
  } finally {
    globalThis.WebSocket = Original;
  }
});

test('the page measures its routes from synchronization on, without touching the stream', () => {
  class Socket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 1; bufferedAmount = 0; sent = [];
    constructor(url) { super(); this.url = url; opened.push(this); }
    send(data) { this.sent.push(data); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    receive(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
  }
  const opened = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  try {
    const primary = new Socket();
    const delivery = mirrorNetplayDownlink(primary, 'wss://test.invalid/netplay-mirror', {
      duplex: true, separateUrl: 'wss://backup.invalid/netplay-mirror' });
    const received = [];
    delivery.stream.onmessage = ({ data }) => received.push(typeof data === 'string' ? data : new Uint8Array(data)[0]);
    primary.receive(sequencePacket(0, Uint8Array.of(10)));
    assert.equal(delivery.measure(), undefined);
    delivery.startMirror();
    const separate = opened.at(-1);
    separate.dispatchEvent(new Event('open'));
    separate.receive(sequencePacket(1, Uint8Array.of(11)));
    primary.receive(sequencePacket(1, Uint8Array.of(11)));
    primary.receive('text');
    primary.receive(sequencePacket(2, Uint8Array.of(12)));
    separate.receive(sequencePacket(2, Uint8Array.of(12)));
    assert.deepEqual(received, [10, 11, 'text', 12]);
    separate.bufferedAmount = 256 * 1024;
    delivery.stream.send(Uint8Array.of(1));
    assert.equal(separate.sent.length, 0);
    const report = delivery.measure();
    assert.deepEqual([report.packets, report.contested, report.gaps.count], [2, 2, 1]);
    assert.deepEqual([report.routes.primary.first, report.routes.separate.first], [1, 1]);
    assert.equal(report.routes.primary.open, true);
    assert.equal(report.routes.separate.skipped, 1);
    separate.close();
    assert.equal(delivery.measure().routes.separate.open, false);
    delivery.stream.close();
  } finally {
    globalThis.WebSocket = Original;
  }
});

/** A synchronized guest whose sockets the test plays by hand. */
function takeover(t, { openMirror = true, ...options } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sockets = [];
  class Socket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0; bufferedAmount = 0; sent = []; closed = undefined;
    /** Whether the other end can no longer confirm a close. */
    dead = false;
    constructor(url) { super(); this.url = String(url); sockets.push(this); }
    open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
    send(data) { this.sent.push(data); }
    /** The other end answers a close with the same code, or with 1005 when there was none. */
    close(code) {
      if (this.readyState > 1) return;
      this.closed = code ?? 1005;
      if (this.dead) { this.readyState = 2; return; }
      this.end(this.readyState ? this.closed : 1006);
    }
    end(code, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      if (code === 1006) this.dispatchEvent(new Event('error'));
      this.dispatchEvent(new CloseEvent('close', { code, reason }));
    }
    receive(data) { this.dispatchEvent(new MessageEvent('message', { data: typeof data === 'string' ? data : data.buffer })); }
  }
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = Socket;
  t.after(() => { globalThis.WebSocket = Original; });
  const primary = new Socket('wss://main.invalid/netplay?duplex=key');
  primary.open();
  const { stream, startMirror, measure } = mirrorNetplayDownlink(primary, 'wss://main.invalid/netplay-mirror?duplex=key', {
    duplex: true, separateUrl: 'wss://backup.invalid/netplay-mirror?duplex=key', ...options });
  const log = { received: [], texts: [], closed: [], errors: 0 };
  stream.onmessage = ({ data }) => log.received.push(new Uint8Array(data)[0]);
  stream.onerror = () => { log.errors++; };
  stream.addEventListener('message', event => { log.texts.push(event.data); event.preventDefault(); });
  stream.addEventListener('close', ({ code, reason }) => log.closed.push([code, reason]));
  startMirror();
  const mirror = sockets.at(-1);
  if (openMirror) mirror.open();
  const packet = (sequence, value = sequence) => sequencePacket(sequence, Uint8Array.of(value));
  const from = start => sockets.slice(start).map(socket => new URL(socket.url).host);
  return { sockets, primary, mirror, stream, measure, log, packet, from, tick: ms => t.mock.timers.tick(ms) };
}

test('a lost main connection stays unnoticed while the page resumes it on the open mirror\'s address', t => {
  const { sockets, primary, mirror, stream, measure, log, packet } = takeover(t);
  primary.receive(packet(0));
  stream.send(Uint8Array.of(10));
  primary.end(1006);
  assert.equal(stream.readyState, stream.OPEN);
  assert.deepEqual([log.closed, log.errors], [[], 0]);
  assert.equal(measure().routes.primary.open, false);

  // Play goes on through the mirror, and a packet that only the main connection carries has to wait.
  stream.send(Uint8Array.of(11));
  stream.send(new Uint8Array(600).fill(12));
  assert.deepEqual(mirror.sent, [packet(0, 10), packet(1, 11)]);
  mirror.receive(packet(1));
  mirror.receive(packet(3));
  assert.deepEqual(log.received, [0, 1]);

  const resumed = sockets.at(-1);
  assert.equal(resumed.url, 'wss://backup.invalid/netplay-resume?duplex=key');
  resumed.open();
  assert.deepEqual(resumed.sent, ['{"type":"resume","next":2}']);
  stream.send(Uint8Array.of(13));
  assert.equal(resumed.sent.length, 1, 'nothing before the host has said what it misses');
  resumed.receive('{"type":"resumed","next":1,"connection":1}');
  assert.deepEqual(resumed.sent.slice(1).map(data => [data[3], data[4], data.length]), [[1, 11, 5], [2, 12, 604], [3, 13, 5]]);
  resumed.receive(packet(2));
  resumed.receive(packet(3));
  resumed.receive('{"type":"roster","seats":[]}');
  assert.deepEqual(log.received, [0, 1, 2, 3]);
  assert.deepEqual(log.texts, ['{"type":"roster","seats":[]}'], 'the page hears of the room, not of the switch');
  stream.send(Uint8Array.of(14));
  assert.deepEqual([resumed.sent.at(-1), mirror.sent.at(-1)], [packet(4, 14), packet(4, 14)]);
  assert.deepEqual([measure().routes.primary.open, measure().routes.primary.opened], [true, 2]);

  // What the room chooses ends the game with its reason.
  resumed.end(1000, 'Room expired');
  assert.deepEqual(log.closed, [[1000, 'Room expired']]);
  assert.equal(stream.readyState, stream.CLOSED);
  assert.equal(mirror.closed, leftCode);
});

test('the page asks one address after the other until one of them answers', t => {
  const { sockets, primary, log, from, tick } = takeover(t);
  const start = sockets.length;
  primary.end(1012);
  sockets.at(-1).end(1006);
  tick(500);
  assert.deepEqual(from(start), ['backup.invalid', 'main.invalid']);
  // The main address does not answer at all. The other one is asked again in the meantime.
  const silent = sockets.at(-1);
  tick(500);
  tick(500);
  assert.deepEqual(from(start), ['backup.invalid', 'main.invalid', 'backup.invalid']);
  const asked = sockets.at(-1);
  asked.open();
  silent.open();
  assert.deepEqual([silent.sent, silent.closed], [[], retryCode], 'one question at a time');
  // No answer comes. The page gives this connection up and keeps its place.
  for (let i = 0; i < 4; i++) tick(500);
  assert.equal(asked.closed, retryCode);
  assert.deepEqual(log.closed, []);
  const next = sockets.at(-1);
  assert.equal(next.readyState, 0);
  next.open();
  next.receive('{"type":"resumed","next":0,"connection":4}');
  const count = sockets.length;
  tick(2000);
  assert.equal(sockets.length, count, 'the search has ended');
  assert.deepEqual(log.closed, []);
});

test('news from the host replaces a main connection that still looks open, but not its successor', t => {
  const { sockets, primary, mirror, log, packet } = takeover(t);
  mirror.receive('{"type":"main-lost","connection":0}');
  assert.equal(primary.closed, retryCode);
  const resumed = sockets.at(-1);
  resumed.open();
  // Told twice, and once more after the switch, on a route that is slower than the new connection.
  mirror.receive('{"type":"main-lost","connection":0}');
  resumed.receive('{"type":"resumed","next":0,"connection":1}');
  mirror.receive('{"type":"main-lost","connection":0}');
  assert.equal(resumed.readyState, 1);
  assert.equal(sockets.at(-1), resumed);
  primary.receive(packet(0, 99));
  resumed.receive(packet(0, 1));
  assert.deepEqual(log.received, [1], 'the old connection has no say any more');
  mirror.receive('{"type":"main-lost","connection":1}');
  assert.equal(resumed.closed, retryCode);
  assert.notEqual(sockets.at(-1), resumed);
  assert.deepEqual(log.closed, []);
});

test('the game ends when no route is left, or no main connection returns in time', t => {
  const { primary, mirror, sockets, stream, log, tick } = takeover(t);
  primary.end(1006);
  tick(5000);
  tick(5000);
  assert.deepEqual(log.closed, [], 'the mirror still carries the game');
  mirror.end(1006);
  tick(5900);
  assert.deepEqual(log.closed, []);
  tick(200);
  assert.deepEqual(log.closed, [[1006, '']]);
  assert.equal(stream.readyState, stream.CLOSED);
  const count = sockets.length;
  tick(5000);
  assert.equal(sockets.length, count);
  assert.ok(sockets.every(socket => socket.readyState === 3), 'nothing stays open');
  t.mock.timers.reset();

  const waiting = takeover(t);
  waiting.primary.end(1006);
  for (let i = 0; i < 119; i++) waiting.tick(500);
  assert.deepEqual(waiting.log.closed, []);
  waiting.tick(600);
  assert.deepEqual(waiting.log.closed, [[1006, '']]);
  assert.equal(waiting.mirror.closed, leftCode);
});

test('leaving during the search tells the host, and the host can end the game as well', async t => {
  const { primary, mirror, sockets, stream, log } = takeover(t);
  primary.end(1006);
  sockets.at(-1).open();
  stream.close();
  assert.equal(mirror.closed, leftCode);
  assert.equal(stream.readyState, stream.CLOSING);
  await Promise.resolve();
  assert.equal(log.closed.length, 1);
  assert.equal(stream.readyState, stream.CLOSED);
  assert.ok(sockets.every(socket => socket.readyState === 3));
  t.mock.timers.reset();

  const loaded = takeover(t);
  loaded.primary.end(1006);
  loaded.mirror.end(1000, 'Saved game loaded');
  assert.deepEqual(loaded.log.closed, [[1000, 'Saved game loaded']]);
  t.mock.timers.reset();

  const refused = takeover(t);
  refused.primary.end(1006);
  refused.sockets.at(-1).open();
  refused.sockets.at(-1).end(1008);
  assert.deepEqual(refused.log.closed, [[1008, '']]);
  t.mock.timers.reset();

  // The host misses a packet that this page no longer has.
  const gone = takeover(t);
  for (let i = 0; i < 2049; i++) gone.stream.send(Uint8Array.of(1));
  gone.primary.end(1006);
  gone.sockets.at(-1).open();
  gone.sockets.at(-1).receive('{"type":"resumed","next":0,"connection":1}');
  assert.deepEqual(gone.log.closed, [[1006, '']]);
  assert.equal(gone.sockets.at(-1).closed, leftCode);
});

test('a page that was not synchronized, or has no numbered input, ends with its connection', t => {
  const plain = takeover(t, { duplex: false });
  plain.primary.end(1006);
  assert.deepEqual([plain.log.closed, plain.log.errors], [[[1006, '']], 1]);
  assert.equal(plain.mirror.readyState, 3);
  t.mock.timers.reset();
  const { primary, stream, log } = takeover(t);
  primary.end(1001);
  assert.deepEqual([log.closed, stream.readyState], [[], stream.OPEN], 'the host never says 1001 itself');
});

test('a mirror leaves out what is too far ahead, and the main connection brings it later', t => {
  const { primary, mirror, log, packet } = takeover(t);
  mirror.receive(packet(600, 1));
  assert.equal(mirror.readyState, 1);
  for (let i = 0; i <= 600; i++) primary.receive(packet(i, 1));
  assert.equal(log.received.length, 601);
  mirror.receive(new Uint8Array(2));
  assert.equal(mirror.closed, 4002);
  primary.receive(packet(2000, 1));
  assert.equal(primary.closed, 4002);
  assert.equal(log.closed.length, 1, 'packets on the main connection are always in order');
});

test('a guest who found its way back stays, and gets a mirror again', async t => {
  const { sockets, primary, mirror, stream, log, tick } = takeover(t);
  primary.end(1006);
  mirror.end(1006);
  const resumed = sockets.at(-1);
  resumed.open();
  resumed.receive('{"type":"resumed","next":0,"connection":1}');
  tick(3000);
  assert.equal(sockets.at(-1).url, 'wss://main.invalid/netplay-mirror?duplex=key');
  for (let i = 0; i < 130; i++) tick(500);
  assert.deepEqual([log.closed, stream.readyState, resumed.readyState], [[], stream.OPEN, 1]);
});

test('a mirror that opens during the search keeps the place, and an address that never answers is asked again', t => {
  const { sockets, primary, mirror, log, from, tick } = takeover(t, { openMirror: false });
  const start = sockets.length;
  primary.end(1006);
  const [silent] = sockets.slice(start);
  for (let i = 0; i < 7; i++) tick(500);
  assert.deepEqual([silent.closed, from(start)], [undefined, ['backup.invalid', 'main.invalid']]);
  mirror.open();
  for (let i = 0; i < 8; i++) tick(500);
  assert.equal(silent.closed, retryCode);
  assert.deepEqual(from(start).slice(0, 4), ['backup.invalid', 'main.invalid', 'backup.invalid', 'main.invalid']);
  assert.deepEqual(log.closed, []);
});

test('the search uses a backup address that the page learned later', async t => {
  const { sockets, primary, tick } = takeover(t, { separateUrl: undefined,
    discoverMirror: async () => 'wss://later.invalid/netplay-mirror?duplex=key' });
  tick(3000);
  await new Promise(resolve => setImmediate(resolve));
  const later = sockets.at(-1);
  assert.equal(later.url, 'wss://later.invalid/netplay-mirror?duplex=key');
  later.open();
  primary.end(1006);
  assert.equal(sockets.at(-1).url, 'wss://later.invalid/netplay-resume?duplex=key');
});

test('a player who is leaving does not look for a new connection', t => {
  const { sockets, primary, mirror, stream, log } = takeover(t);
  primary.dead = mirror.dead = true;
  stream.close();
  const count = sockets.length;
  mirror.receive('{"type":"main-lost","connection":0}');
  primary.end(1006);
  assert.equal(sockets.length, count);
  assert.deepEqual(log.closed, [[1006, '']]);
});

test('a room that ends is heard on a mirror while the main connection is silent', t => {
  const { sockets, primary, mirror, stream, log, packet, tick } = takeover(t);
  primary.dead = true;
  mirror.end(1000, 'Room expired');
  assert.deepEqual([log.closed, stream.readyState], [[[1000, 'Room expired']], stream.CLOSED]);
  assert.equal(primary.closed, leftCode);
  const count = sockets.length;
  primary.receive(packet(0));
  primary.end(1006);
  tick(5000);
  assert.deepEqual([sockets.length, log.closed.length, log.received], [count, 1, []]);
});
