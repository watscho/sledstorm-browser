import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const adapter = readFileSync(new URL('../research/emulator/retroarch-socket.js', import.meta.url), 'utf8');

function fixture() {
  const frames = [], timers = [], tasks = [], microtasks = [];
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
  // Keep canceled callbacks callable to exercise races with already queued events.
  runInNewContext(adapter, { Module, MainLoop, SOCKFS: { websocket_sock_ops: {} },
    document, MessageChannel, performance, requestAnimationFrame, cancelAnimationFrame() {},
    queueMicrotask: fn => microtasks.push(fn),
    setTimeout: fn => timers.push(fn), clearTimeout() {} });
  Module.sledInstallNetplay('guest', socket);
  return { Module, MainLoop, frames, timers, tasks, microtasks, document, socket, status };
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
