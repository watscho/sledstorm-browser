import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const adapter = readFileSync(new URL('../research/emulator/retroarch-socket.js', import.meta.url), 'utf8');

/** Hands over the first message, like Emscripten's SOCKFS. MSG_PEEK (2) leaves it queued. */
function recvmsg({ recv_queue: queue }, length, flags) {
  if (!queue.length) return null;
  const { data } = queue[0];
  const buffer = data.subarray(0, length);
  if (flags & 2) return { buffer };
  queue.shift();
  if (length < data.length) queue.unshift({ data: data.subarray(length) });
  return { buffer };
}

function fixture(role = 'guest') {
  const frames = [], timers = [], delays = [], tasks = [], microtasks = [];
  const socket = new EventTarget(), document = Object.assign(new EventTarget(), { hidden: false });
  const requestAnimationFrame = fn => frames.push(fn);
  const MainLoop = { requestAnimationFrame };
  const status = { 2: 90, 5: 0, 6: 90 };
  const Module = { sledDedicatedClient: true, sledCanWake: () => true,
    _sled_netplay_status: field => status[field] };
  class MessageChannel {
    port1 = { close() {} };
    port2 = { close() {}, postMessage: data => tasks.push(() => this.port1.onmessage({ data })) };
  }
  const clock = { now: () => clock.time, time: 1000 };
  const SOCKFS = { websocket_sock_ops: { recvmsg }, sockets: [], getSocket: fd => SOCKFS.sockets[fd] ?? null };
  // Keep canceled callbacks callable to exercise races with already queued events.
  const context = { Module, MainLoop, SOCKFS,
    document, MessageChannel, performance: clock, requestAnimationFrame, cancelAnimationFrame() {},
    queueMicrotask: fn => microtasks.push(fn),
    setTimeout: (fn, delay) => { delays.push(delay); return timers.push(fn); }, clearTimeout() {} };
  runInNewContext(adapter, context);
  Module.sledInstallNetplay(role, socket, 'ws://room.invalid/', 55435, 'room');
  return { Module, MainLoop, frames, timers, delays, tasks, microtasks, document, socket, status, clock, SOCKFS, context };
}

test('a control change promotes one pending poll and ignores stale callbacks', () => {
  const { Module, MainLoop, frames, timers, microtasks } = fixture();
  let calls = 0;
  const poll = () => { calls++; MainLoop.requestAnimationFrame(poll); };
  MainLoop.requestAnimationFrame(poll);
  Module.sledWakeNetplay?.();
  Module.sledWakeNetplay?.();
  assert.equal(microtasks.length, 1);
  microtasks[0]();
  frames[0]();
  timers[0]();
  Module.sledWakeNetplay();
  microtasks[0]();
  assert.equal(calls, 1);
  microtasks[1]();
  assert.equal(calls, 2);
});

test('visibility changes and disconnect preserve one callback on the appropriate scheduler', () => {
  const { Module, MainLoop, frames, microtasks, timers, document, socket } = fixture();
  let calls = 0;
  MainLoop.requestAnimationFrame(() => calls++);
  Module.sledWakeNetplay?.();
  assert.equal(microtasks.length, 1);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  microtasks[0]();
  Module.sledWakeNetplay();
  assert.equal(microtasks.length, 1);
  timers.at(-1)();
  assert.equal(calls, 1);
  document.hidden = false;
  MainLoop.requestAnimationFrame(() => calls++);
  Module.sledWakeNetplay();
  socket.dispatchEvent(new Event('close'));
  microtasks.at(-1)();
  assert.equal(calls, 1);
  frames.at(-1)();
  assert.equal(calls, 2);
  assert.equal(Module.sledWakeNetplay, undefined);
});

test('input cannot displace paint, replay, catch-up or a non-racing client', () => {
  for (const flags of [{ sledPaintWideFrame: true }, { sledCanWake: () => false },
    { sledReplayPending: true }, { sledCatchup: true }, { sledDedicatedClient: false }]) {
    const { Module, MainLoop, microtasks } = fixture();
    MainLoop.requestAnimationFrame(() => {});
    Object.assign(Module, flags);
    Module.sledWakeNetplay?.();
    assert.equal(microtasks.length, 0);
  }
});

function queued(behind, { available = behind, progress = 1, flags = {} } = {}) {
  const f = fixture();
  const { Module, MainLoop, status, frames } = f;
  const poll = () => {
    status[2] += progress;
    status[5] = behind;
    status[6] = status[2] + available;
    Object.assign(Module, flags);
    MainLoop.requestAnimationFrame(poll);
  };
  MainLoop.requestAnimationFrame(poll);
  frames[0]();
  return f;
}

test('only two to five pending frames with complete input qualify after a normal step', () => {
  for (const behind of [0, 1, 2, 3, 5, 6, 11, 12]) {
    assert.equal(queued(behind).tasks.length, Number(behind >= 2 && behind <= 5), String(behind));
  }
  for (const available of [0, 1]) assert.equal(queued(5, { available }).tasks.length, 0);
  for (const progress of [0, 8, -1]) assert.equal(queued(3, { progress }).tasks.length, 0);
  for (const flags of [{ sledPaintWideFrame: true }, { sledCanWake: () => false },
    { sledDedicatedClient: false }, { sledCanWake: undefined }]) {
    assert.equal(queued(5, { flags }).tasks.length, 0);
  }
});

test('a persistent queue yields after one posted step and coalesces key wakeups', () => {
  const { Module, frames, tasks, microtasks, status } = queued(4);
  assert.equal(tasks.length, 1);
  Module.sledWakeNetplay();
  assert.equal(microtasks.length, 0);
  tasks[0]();
  assert.equal(status[2], 92);
  assert.equal(tasks.length, 1);
  assert.equal(frames.length, 2);
  frames[1]();
  assert.equal(tasks.length, 2);
  tasks[0]();
  assert.equal(status[2], 93);
});

test('hiding or closing while draining a short queue retires the posted task', () => {
  for (const close of [false, true]) {
    const { document, socket, tasks, timers, frames, status } = queued(2);
    assert.equal(tasks.length, 1);
    if (close) socket.dispatchEvent(new Event('close'));
    else {
      document.hidden = true;
      document.dispatchEvent(new Event('visibilitychange'));
    }
    tasks[0]();
    assert.equal(status[2], 91);
    (close ? frames : timers).at(-1)();
    assert.equal(status[2], 92);
    assert.equal(tasks.length, 1);
  }
});

/** A guest that runs ahead: each poll runs one step unless the page holds it. */
function ahead(delay, { progress = () => 1, flags = {} } = {}) {
  const f = fixture();
  const { Module, MainLoop, SOCKFS, status, socket } = f;
  const ops = SOCKFS.websocket_sock_ops;
  f.received = [];
  ops.createPeer = (sock, ws) => {
    ws.onmessage = ({ data }) => f.received.push(data);
    return { addr: 1, port: 2 };
  };
  ops.connect({ type: 1 }, '127.0.0.1', 55435);
  f.receive = data => socket.onmessage({ data });
  f.delay = delay;
  f.calls = 0;
  Module.sledStepDelay = () => f.delay;
  Object.assign(Module, flags);
  const poll = () => {
    f.calls++;
    status[2] += progress(f.calls);
    MainLoop.requestAnimationFrame(poll);
  };
  MainLoop.requestAnimationFrame(poll);
  return f;
}

test('a guest that runs ahead starts its steps by the clock', () => {
  const f = ahead(7.4);
  assert.deepEqual([f.frames.length, f.tasks.length, f.delays], [0, 0, [7.4]]);
  f.timers[0]();
  assert.equal(f.calls, 1);
  assert.deepEqual([f.frames.length, f.tasks.length, f.timers.length], [0, 0, 2]);
  // An overdue step does not wait for a picture or a timer.
  f.delay = -3;
  f.timers[1]();
  assert.deepEqual([f.calls, f.frames.length, f.tasks.length, f.timers.length], [2, 0, 1, 2]);
  f.tasks[0]();
  assert.deepEqual([f.calls, f.tasks.length], [3, 2]);
  // A key can not start a step early.
  f.delay = 5;
  f.tasks[1]();
  f.Module.sledWakeNetplay();
  assert.equal(f.microtasks.length, 0);
});

test('the pads of late steps are read before a replay goes on', () => {
  const { Module, socket } = fixture();
  const order = [];
  Object.assign(Module, { sledTakePads: () => order.push('pads'), sledAfterFrame: () => order.push('done'),
    _sled_netplay_resume_replay: () => { order.push('replay'); Module.sledReplayPending = order.length < 4; } });
  assert.equal(Module.sledResumeReplay(), false);
  Module.sledReplayPending = true;
  assert.equal(Module.sledResumeReplay(), true);
  assert.equal(Module.sledResumeReplay(), true);
  assert.deepEqual(order, ['pads', 'pads', 'replay', 'pads', 'replay', 'done']);
  socket.dispatchEvent(new Event('close'));
  assert.equal(Module.sledResumeReplay(), false);
  assert.equal(order.length, 6);
});

test('news from the room reaches a guest that waits for its next step', () => {
  const f = ahead(9, { progress: call => Number(call > 3) });
  f.receive('a');
  f.receive('b');
  // Both messages are read in one poll, and the clock still starts the step.
  assert.deepEqual([f.received, f.calls, f.tasks.length], [['a', 'b'], 0, 1]);
  f.tasks[0]();
  assert.deepEqual([f.calls, f.delays], [1, [9, 9]]);
  f.timers[0]();
  assert.equal(f.calls, 1);
  for (let i = 1; i < 3; i++) {
    f.receive('c');
    f.tasks[i]();
  }
  assert.equal(f.calls, 3);
  // Polls before the step's time say nothing about a step that cannot run.
  f.delay = -1;
  f.timers[3]();
  assert.deepEqual([f.calls, f.tasks.length, f.frames.length], [4, 4, 0]);
  // An overdue step reads the news by itself.
  f.receive('d');
  assert.equal(f.tasks.length, 4);
});

test('news from the room does not disturb other schedules', () => {
  for (const [delay, flags] of [[undefined, {}], [5, { sledPaintWideFrame: true }], [5, { sledReplayPending: true }]]) {
    const f = ahead(delay, { flags });
    const posted = f.tasks.length;
    f.receive('a');
    assert.deepEqual([f.received.length, f.tasks.length], [1, posted]);
  }
});

test('an overdue step that cannot run returns to the pictures', () => {
  const f = ahead(-1, { progress: call => Number(call !== 2 && call < 5) });
  for (let i = 0; i < 6; i++) f.tasks[i]?.();
  // One poll without progress may only have given way to a picture.
  assert.deepEqual([f.calls, f.tasks.length, f.frames.length, f.timers.length], [6, 6, 1, 1]);
  f.frames[0]();
  assert.deepEqual([f.calls, f.tasks.length, f.frames.length], [7, 6, 2]);
});

test('pictures, replay, catch-up and hidden pages keep their own schedule', () => {
  assert.equal(ahead(undefined).frames.length, 1);
  assert.equal(ahead(5, { flags: { sledPaintWideFrame: true } }).frames.length, 1);
  for (const flags of [{ sledReplayPending: true }, { sledCatchup: true }]) {
    const f = ahead(5, { flags });
    assert.deepEqual([f.tasks.length, f.timers.length], [1, 0]);
  }
  const f = ahead(5);
  f.document.hidden = true;
  f.document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(f.delays, [5, 1000 / 60]);
  f.timers[0]();
  assert.equal(f.calls, 0);
  f.timers[1]();
  assert.equal(f.calls, 1);
});

test('closing the room hands an overdue step to the ordinary scheduler', () => {
  const f = ahead(-1);
  f.socket.dispatchEvent(new Event('close'));
  f.tasks[0]();
  assert.equal(f.calls, 0);
  f.frames[0]();
  assert.equal(f.calls, 1);
});

test('the room knows when each pad arrived', () => {
  const { Module, SOCKFS, socket, clock, context } = fixture('worker');
  assert.equal(fixture().Module.sledPadAge, undefined);
  const ops = SOCKFS.websocket_sock_ops;
  const children = [];
  context.WebSocket = class extends EventTarget { send() {} close() {} };
  Object.assign(SOCKFS, { emit() {}, createSocket: () => {
    const sock = { recv_queue: [], stream: { fd: 7 } };
    children.push(sock);
    SOCKFS.sockets[7] = sock;
    return sock;
  } });
  let channel;
  let looks = 0;
  ops.createPeer = (sock, ws) => {
    channel = ws;
    ws.addEventListener('message', ({ data }) => {
      if (data.byteLength) sock.recv_queue.push({ bytes: new Uint8Array(data), get data() { looks++; return this.bytes; } });
    });
    return { addr: 1, port: 2 };
  };
  const listener = { type: 1, sport: 55435, stream: { fd: 3 }, pending: [] };
  socket.send = () => {};
  ops.listen(listener, 4);
  let opened;
  context.WebSocket = class extends context.WebSocket { constructor() { super(); opened = this; } };
  socket.dispatchEvent(new MessageEvent('message', { data: 'a'.repeat(48) }));
  opened.dispatchEvent(new Event('open'));
  const [child] = children;
  const receive = (size, time) => {
    clock.time = time;
    channel.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(size) }));
  };
  receive(20, 1010);
  receive(20, 1020);
  receive(0, 1025);
  receive(30, 1030);
  clock.time = 1040;
  // RetroArch has read the first two messages and still has to parse the second.
  assert.equal(ops.recvmsg(child, 100, 2).buffer.length, 20);
  for (let i = 0; i < 2; i++) assert.equal(ops.recvmsg(child, 100, 0).buffer.length, 20);
  assert.equal(Module.sledPadAge(7, 20), 30);
  assert.equal(Module.sledPadAge(7, 0), 20);
  // A pad can end inside a message, and a message can be read in part.
  assert.equal(ops.recvmsg(child, 20, 0).buffer.length, 20);
  assert.equal(Module.sledPadAge(7, 0), 10);
  assert.equal(ops.recvmsg(child, 100, 0).buffer.length, 10);
  assert.equal(ops.recvmsg(child, 100, 0), null);
  assert.equal(Module.sledPadAge(7, 5), 10);
  assert.equal(Module.sledPadAge(7, 0), 10);
  // Players who do not run ahead never ask. Their record stays small.
  for (let i = 0; i < 1000; i++) receive(1, 2000 + i);
  // A guest who floods the room cannot make every pad cost as much as the queue is long.
  looks = 0;
  for (let i = 0; i < 1000; i++) Module.sledPadAge(7, 0);
  assert.equal(looks, 0);
  while (child.recv_queue.length) ops.recvmsg(child, 100, 0);
  assert.equal(Module.sledPadAge(7, 900), 199);
  assert.equal(Module.sledPadAge(7, 0), 0);
  assert.equal(Module.sledPadAge(9, 0), 0);
});
