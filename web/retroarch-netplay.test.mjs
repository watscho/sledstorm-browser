import assert from 'node:assert/strict';
import test from 'node:test';
import { advancePalSteering, checkNetplayInvitation, prepareNetplay, driveRetroPad } from './retroarch-netplay.js';

function palRace() {
  const ram = new Uint8Array(new ArrayBuffer(0x200000 + 8), 8);
  ram[0xd6980] = 1;
  ram[0xd6a10] = 4;
  ram[0xdb198] = 8;
  ram.set([0x80, 0x5a], 0xec260);
  ram.set([0, 0x80], 0xdac58);
  for (let seat = 0; seat < 4; seat++) {
    ram.set([0x41, 0x5a, [0xff, 0x7f, 0xdf, 0x7f][seat]], 0xec262 + 8 * seat);
    ram.set([0, 0x41, 0xff], 0xdac5a + 8 * seat);
    ram.set([1, 4, 2, 0, seat, 0, 0, 0, 0x93], 0xda9f8 + 20 * seat);
  }
  return ram;
}

test('a second rewind at release reads the restored PAL response and only advances seats 1–3', () => {
  const ram = palRace(), checkpoint = ram.slice(), expected = ram.slice();
  expected[0xdaa00] = 0x13;
  expected[0xdaa14] = 0x93;
  expected[0xdaa28] = 0x33;
  for (let pass = 0; pass < 2; pass++) {
    ram.set(checkpoint);
    ram[0xdaa14] = 0x13;
    advancePalSteering(ram);
    assert.deepEqual(ram, expected);
    ram[0xec26c] = 0xff;
    advancePalSteering(ram);
    assert.equal(ram[0xdaa14], 0x13);
  }
});

test('invalid PAL state or fourth controller prevents every held-button write', () => {
  const short = palRace().subarray(0, 64);
  assert.doesNotThrow(() => advancePalSteering(short));
  for (const address of [0xd6980, 0xd6a10, 0xc3ca0, 0xc34e0, 0xdb198,
    0xec260, 0xdac59, 0xec27b, 0xdac73, 0xdaa34, 0xdaa38]) {
    const ram = palRace();
    ram[address] = ram[address] ? 0 : 1;
    const before = ram.slice();
    advancePalSteering(ram);
    assert.deepEqual(ram, before, address.toString(16));
  }
});

function storage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

function keyboardFixture(t, options = {}) {
  const game = new EventTarget();
  let modal = false, focused = true, wakes = 0;
  const globals = {
    window: new EventTarget(),
    document: Object.assign(new EventTarget(), { hasFocus: () => focused, hidden: false,
      querySelector: selector => selector === '#game' ? game : modal ? {} : null }),
    navigator: { getGamepads: () => [] },
  };
  for (const [name, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => saved ? Object.defineProperty(globalThis, name, saved) : delete globalThis[name]);
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  const calls = [];
  const module = {};
  const drive = driveRetroPad({ Module: module, gameManager: { setKeyboardEnabled() {},
    functions: { simulateInput: (...args) => calls.push(args) } }, elements: { parent: new EventTarget() } },
  { keyMap: { ArrowLeft: 7, ArrowRight: 5 }, wakeInput: () => wakes++, ...options });
  const key = (type, options = {}) => game.dispatchEvent(Object.assign(new Event(type), { code: 'ArrowLeft', ...options }));
  return { module, drive, key, calls, wakes: () => wakes,
    setModal: value => { modal = value; }, blur: () => { focused = false; window.dispatchEvent(new Event('blur')); } };
}

test('only changed, eligible game keys request an early poll without submitting a pad from the handler', t => {
  const { drive, key, calls, wakes, setModal, blur } = keyboardFixture(t);
  key('keydown', { metaKey: true });
  key('keydown', { code: 'KeyX' });
  key('keydown');
  key('keydown', { repeat: true });
  assert.equal(wakes(), 1);
  assert.deepEqual(calls, []);
  drive();
  key('keyup');
  key('keyup');
  assert.equal(wakes(), 2);
  drive();
  assert.deepEqual(calls, [[0, 6, 1], [0, 6, 0]]);
  setModal(true);
  key('keydown');
  setModal(false);
  blur();
  key('keyup');
  assert.equal(wakes(), 2);
});

test('a short turn survives intervening callbacks only until the first unsent pad', t => {
  let live = true;
  let now = 500;
  t.mock.method(performance, 'now', () => now);
  const { module, drive, key, setModal, blur } = keyboardFixture(t, { bufferSteering: () => live });
  const tap = (code = 'ArrowLeft') => { key('keydown', { code }); key('keyup', { code }); };
  assert.equal(typeof module.sledReadSteering, 'function');
  tap();
  drive();
  drive();
  assert.equal(module.sledReadSteering(1), 64);
  assert.equal(module.sledReadSteering(1), 0);
  tap();
  assert.equal(module.sledReadSteering(128), 0);
  tap();
  tap('ArrowRight');
  assert.equal(module.sledReadSteering(0), 128);
  tap();
  now += 81;
  assert.equal(module.sledReadSteering(0), 0);
  tap();
  live = false;
  assert.equal(module.sledReadSteering(0), 0);
  tap();
  live = true;
  assert.equal(module.sledReadSteering(0), 0);
  tap();
  setModal(true);
  drive();
  setModal(false);
  assert.equal(module.sledReadSteering(0), 0);
  tap();
  blur();
  assert.equal(module.sledReadSteering(0), 0);
});

test('a save dialog releases physical controller input and returns it after closing', () => {
  let modal = false;
  const game = new EventTarget();
  const globals = {
    window: new EventTarget(),
    document: { hasFocus: () => true, hidden: false, addEventListener() {}, querySelector: selector => selector === '#game' ? game : modal ? {} : null },
    navigator: { getGamepads: () => [{ index: 0, mapping: 'standard', buttons: [{ pressed: true }], axes: [0, 0] }] },
  };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true });
  const calls = [];
  try {
    const drive = driveRetroPad({ gameManager: { setKeyboardEnabled() {}, functions: { simulateInput: (...args) => calls.push(args) } }, elements: { parent: new EventTarget() } },
      { keyMap: {}, gamepadIndex: () => 0 });
    drive(); assert.deepEqual(calls.at(-1), [0, 0, 1]);
    modal = true; drive(); assert.deepEqual(calls.at(-1), [0, 0, 0]);
    modal = false; drive(); assert.deepEqual(calls.at(-1), [0, 0, 1]);
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('a browser-hosted guest requests the same controller after closing the tab', async () => {
  const invitation = { v: 8, room: 'a'.repeat(24), token: 'b'.repeat(64) };
  const key = `sled-netplay-seat:${invitation.room}`;
  const preferredSlots = [];
  let availableSlot = 2;
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = Socket.OPEN;
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(text) {
      const message = JSON.parse(text);
      if (message.role !== 'guest') return;
      preferredSlots.push(message.preferredSlot);
      const slot = message.preferredSlot || availableSlot;
      const data = JSON.stringify({ type: 'ready', slot });
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data })));
    }
  }
  const globals = {
    location: new URL('https://game.example/'),
    WebSocket: Socket,
    sessionStorage: storage(),
    localStorage: storage(),
  };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

  const join = () => prepareNetplay({
    Module: { sledInstallNetplay() {}, _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} } },
    gameManager: {},
  }, { invitation, identity: 'c'.repeat(64), options: {}, onClose() {} });

  try {
    const first = await join();
    assert.equal(first.slot, 2);
    assert.equal(localStorage.getItem(key), null);
    first.markSynchronized();

    availableSlot = 1;
    globalThis.sessionStorage = storage();
    const returning = await join();
    assert.equal(preferredSlots.at(-1), 2);
    assert.equal(returning.slot, 2);

    sessionStorage.setItem(key, '1');
    await join();
    assert.equal(preferredSlots.at(-1), 1);
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('a player of a server\'s room can load into it, and a guest of a browser\'s room cannot', async () => {
  const invitation = { v: 8, room: 'a'.repeat(24), token: 'b'.repeat(64) };
  const seatKey = 'd'.repeat(32);
  const notAlone = 'The room is not available for loading a save. Try again when playing alone.';
  const lostRoom = 'Disconnected from the room. Open the invitation again to rejoin.';
  const sockets = [];
  let serverRoom = true;
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = Socket.OPEN;
    sent = [];
    constructor(url) {
      super();
      this.url = String(url);
      sockets.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(data) {
      this.sent.push(data);
      if (typeof data === 'string' && JSON.parse(data).role === 'guest')
        this.say({ type: 'ready', slot: 0, owner: true, seatKey, releaseForLoad: !serverRoom, ...(serverRoom && { restore: true }) });
    }
    say(message) {
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })));
    }
    close() {}
    end(code, reason = '') {
      this.readyState = 3;
      this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
    }
  }
  const globals = {
    location: new URL('https://game.example/'),
    WebSocket: Socket,
    sessionStorage: storage(),
    localStorage: storage(),
  };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

  const closed = [];
  const join = dedicated => prepareNetplay({
    Module: { sledInstallNetplay() {}, _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} } },
    gameManager: {},
  }, { invitation, identity: 'c'.repeat(64), options: {}, dedicated, onClose: reason => closed.push(reason) });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const state = new Uint8Array(8);

  try {
    // The room takes the save: this player's connection closes because the game moved, not because it is lost.
    const player = await join(true);
    const [playing] = sockets;
    assert.equal(typeof player.restore, 'function');
    const load = player.restore(state, 'the-key');
    await assert.rejects(player.restore(state, 'the-key'), /Try again/);
    await turn();
    assert.equal(sockets.length, 2, 'one request per load');
    const request = sockets[1];
    assert.equal(request.url, playing.url);
    assert.deepEqual(JSON.parse(request.sent[0]), { role: 'restore', room: invitation.room, token: invitation.token, seatKey, save: 'the-key' });
    assert.equal(playing.sent.some(data => data === state), false, 'the save stays out of the connection that carries the input');
    request.say({ type: 'restore', state: 'send' });
    await turn();
    assert.equal(request.sent[1], state);
    playing.end(1000, 'Saved game loaded');
    request.say({ type: 'restore', state: 'done' });
    await load;
    assert.deepEqual(closed, []);

    // The room refuses: the game goes on, and a room that is lost later is reported as before.
    const refused = await join(true);
    const refusal = refused.restore(state, 'the-key');
    await turn();
    sockets.at(-1).end(1008, notAlone);
    await assert.rejects(refusal, { message: notAlone });
    assert.deepEqual(closed, []);
    const again = refused.restore(state, 'the-key');
    await turn();
    sockets.at(-1).end(1008, notAlone);
    await assert.rejects(again, { message: notAlone });
    sockets.at(-3).end(1006);
    assert.deepEqual(closed, [lostRoom]);
    await assert.rejects(refused.restore(state, 'the-key'), /Try again/);

    // The room is lost while a load is asked for: the load fails, and the lost room is still reported.
    const leaving = await join(true);
    const roomSocket = sockets.at(-1);
    const failing = leaving.restore(state, 'the-key');
    await turn();
    roomSocket.end(1006);
    assert.deepEqual(closed, [lostRoom]);
    sockets.at(-1).end(1008, notAlone);
    await assert.rejects(failing, { message: notAlone });
    assert.deepEqual(closed, [lostRoom, lostRoom]);

    serverRoom = false;
    assert.equal((await join(false)).restore, undefined);
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('asking about a room names the controller this browser keeps there', async () => {
  // The room of a server answers nobody but the player of a load until that player is back, and the
  // controller key is how it knows that player.
  const invitation = { v: 8, room: 'a'.repeat(24), token: 'b'.repeat(64) };
  const kept = 'd'.repeat(32);
  const asked = [];
  class Socket extends EventTarget {
    constructor() {
      super();
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(text) {
      asked.push(JSON.parse(text));
      queueMicrotask(() => this.dispatchEvent(Object.assign(new Event('close'), { code: 1000, reason: 'Room available' })));
    }
    close() {}
  }
  const globals = { location: new URL('https://game.example/'), WebSocket: Socket, sessionStorage: storage(), localStorage: storage() };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  try {
    await checkNetplayInvitation(invitation);
    assert.deepEqual(asked.at(-1), { role: 'check', room: invitation.room, token: invitation.token });
    localStorage.setItem(`sled-controller-key:${invitation.room}`, kept);
    await checkNetplayInvitation(invitation);
    assert.equal(asked.at(-1).seatKey, kept);
    sessionStorage.setItem(`sled-controller-key:${invitation.room}`, 'e'.repeat(32));
    await checkNetplayInvitation(invitation);
    assert.equal(asked.at(-1).seatKey, 'e'.repeat(32), 'the key of this tab comes first');
    sessionStorage.setItem(`sled-controller-key:${invitation.room}`, 'not a key');
    await checkNetplayInvitation(invitation);
    assert.equal(asked.at(-1).seatKey, undefined);
    // A browser without storage still asks.
    Object.defineProperty(globalThis, 'sessionStorage', { get() { throw new Error('blocked'); }, configurable: true });
    await checkNetplayInvitation(invitation);
    assert.equal(asked.at(-1).seatKey, undefined);
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('a guest on mirrored routes asks the host for its own measurements only', async () => {
  const sockets = [];
  class Socket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 1; bufferedAmount = 0;
    constructor(url) {
      super();
      this.url = new URL(url);
      sockets.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(data) {
      if (typeof data === 'string' && JSON.parse(data).role === 'guest') queueMicrotask(() =>
        this.dispatchEvent(new MessageEvent('message', { data: '{"type":"ready","slot":1}' })));
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  const asked = [];
  let answer = { ok: true, json: async () => ({ packets: 3 }) };
  const globals = { location: new URL('https://game.example/'), WebSocket: Socket, sessionStorage: storage(), localStorage: storage(),
    fetch: async url => { asked.push(String(url)); if (!answer) throw new TypeError('offline'); return answer; } };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  const join = netplayDelivery => prepareNetplay({
    Module: { sledInstallNetplay() {}, _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} } }, gameManager: {},
  }, { invitation: { v: 8, room: 'a'.repeat(24), token: 'b'.repeat(64) }, identity: 'c'.repeat(64), options: {},
    dedicated: true, netplayDelivery, onClose() {} });
  try {
    const plain = await join(undefined);
    assert.equal(plain.measureRoutes, undefined);
    const guest = await join('mirror-v2');
    const primary = sockets.at(-1);
    assert.equal(await guest.measureRoutes(), undefined, 'nothing before synchronization');
    assert.deepEqual(asked, []);
    guest.markSynchronized();
    const measured = await guest.measureRoutes();
    assert.deepEqual(asked, [`/netplay-stats?duplex=${primary.url.searchParams.get('duplex')}`]);
    assert.equal(measured.guest.routes.primary.open, true);
    assert.deepEqual(measured.host, { packets: 3 });
    answer = { ok: false };
    assert.equal((await guest.measureRoutes()).host, null);
    answer = undefined;
    assert.equal((await guest.measureRoutes()).host, null);
    primary.close();
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('the emulator and the page keep one connection when the main WebSocket of a guest is lost', async () => {
  const sockets = [];
  class Socket extends EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 1; bufferedAmount = 0; sent = [];
    constructor(url) {
      super();
      this.url = new URL(url);
      sockets.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    send(data) {
      this.sent.push(data);
      if (typeof data === 'string' && JSON.parse(data).role === 'guest') this.say('{"type":"ready","slot":1,"owner":false}');
    }
    say(data) { queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data }))); }
    close() { this.end(1005); }
    end(code, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.dispatchEvent(new CloseEvent('close', { code, reason }));
    }
  }
  const globals = { location: new URL('https://main.trycloudflare.com/'), WebSocket: Socket, sessionStorage: storage(), localStorage: storage() };
  const originals = Object.fromEntries(Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  const closed = [], rosters = [];
  let installed;
  try {
    const guest = await prepareNetplay({
      Module: { sledInstallNetplay: (...args) => { installed = args; }, _sled_netplay_status() {}, FS: { readFile: () => '', writeFile() {} } },
      gameManager: {},
    }, { invitation: { v: 8, room: 'a'.repeat(24), token: 'b'.repeat(64) }, identity: 'c'.repeat(64), options: {}, dedicated: true,
      netplayDelivery: 'mirror-v2', mirrorOrigin: 'https://backup.trycloudflare.com',
      onClose: reason => closed.push(reason), onRoster: roster => rosters.push(roster.seats) });
    const [role, connection, , , , stream] = installed;
    assert.deepEqual([role, connection === guest.socket, stream], ['guest', true, undefined]);
    const toGame = [];
    connection.onmessage = ({ data }) => toGame.push(data);
    guest.markSynchronized();
    const [primary, mirror] = sockets;
    assert.equal(primary.sent.at(-1), '{"type":"synchronized"}');
    primary.say('{"type":"roster","seats":[1]}');
    await turn();

    primary.end(1006);
    assert.deepEqual([connection.readyState, closed], [Socket.OPEN, []]);
    const resumed = sockets.at(-1);
    assert.equal(resumed.url.href, `wss://backup.trycloudflare.com/netplay-resume?duplex=${primary.url.searchParams.get('duplex')}`);
    await turn();
    resumed.say('{"type":"resumed","next":0,"connection":1}');
    resumed.say('{"type":"roster","seats":[2]}');
    resumed.say('{"type":"ownership","owner":true}');
    await turn();
    assert.deepEqual([rosters, guest.owner, toGame], [[[1], [2]], true, []]);

    // No route is left, and the page says what it always said.
    mirror.end(1000);
    resumed.end(1000);
    assert.deepEqual(closed, ['Disconnected from the room. Open the invitation again to rejoin.']);
  } finally {
    for (const [name, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
