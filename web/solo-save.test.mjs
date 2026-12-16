import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { trackSoloSave } from './solo-save.js';

function session(t) {
  const button = new EventTarget();
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    querySelector: id => id === '#solo-save' ? button : new EventTarget(),
  });
  const window = new EventTarget();
  Object.assign(globalThis, { document, window });
  t.after(() => {
    window.dispatchEvent(new Event('pagehide'));
    delete globalThis.document;
    delete globalThis.window;
  });
  let tick, exit, dialog;
  t.mock.method(globalThis, 'setInterval', (callback, ms) => {
    assert.equal(ms, 15000);
    tick = callback;
  });
  const saved = [];
  const heap = new Uint8Array(4456473);
  const screenshots = [];
  const emulator = {
    Module: { HEAPU8: heap, sledWideGpuScreenshot: () => { screenshots.push('wide'); } },
    gameManager: {
      functions: { saveStateInfo: () => '4456472|1|1' },
      screenshot() { screenshots.push('software'); throw new Error('No preview available'); },
    },
  };
  trackSoloSave(emulator, { writeAuto: source => saved.push(source) }, () => true,
    callback => { exit = callback; }, assert.fail, undefined,
    { isOpen: () => false, open: context => { dialog = context; } },
    () => ({ progress: 'all', camera: false }));
  return {
    heap, tick, exit, saved, screenshots,
    hide() { document.hidden = true; document.dispatchEvent(new Event('visibilitychange')); },
    manual() { button.dispatchEvent(new Event('click')); return dialog.capture(); },
  };
}

test('timer, hide and exit save independent checkpoints without invoking either renderer', async t => {
  const s = session(t);
  s.heap[1] = 4;
  s.tick();
  await setImmediate();
  s.heap[1] = 7;
  s.hide();
  await setImmediate();
  s.heap[1] = 9;
  assert.equal(await s.exit(), true);
  assert.deepEqual(s.screenshots, []);
  assert.deepEqual(s.saved.map(record => record.state[0]), [4, 7, 9]);
  for (const record of s.saved) {
    assert.equal(record.state.length, 4456472);
    assert.deepEqual(record.preview, new Uint8Array());
    assert.deepEqual(record.settings, { progress: 'all', camera: false });
  }
});

test('manual capture requests a preview and keeps the checkpoint if the screenshot fails', async t => {
  const s = session(t);
  const record = await s.manual();
  assert.deepEqual(s.screenshots, ['wide', 'software']);
  assert.equal(record.state.length, 4456472);
  assert.deepEqual(record.preview, new Uint8Array());
  assert.equal(s.saved.length, 0);
});
