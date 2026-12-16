import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { packetEnd } from '../research/emulator/sled-enge-adapter.js';

test('a shaded snow line consumes both colors and both coordinates', () => {
  const words = Uint32Array.of(0x50f8f8f8, 0x00800050, 0x00404040, 0xffff0068, 0xe6000000);
  assert.equal(packetEnd(words, 0, words.length), 4);
  assert.equal(packetEnd(words, 4, words.length), 5);
});

test('polyline termination follows the flat or shaded word stride', () => {
  const flat = Uint32Array.of(0x48ffffff, 0, 1, 2, 0x50005000);
  const shaded = Uint32Array.of(0x58ffffff, 0, 0x303030, 1, 0x202020, 2, 0x50005000);
  assert.equal(packetEnd(flat, 0, flat.length), flat.length);
  assert.equal(packetEnd(shaded, 0, shaded.length), shaded.length);
  assert.ok(packetEnd(shaded, 0, shaded.length - 1) > shaded.length - 1);
  assert.ok(packetEnd(Uint32Array.of(0xa0000000), 0, 1) > 1);
});

async function preview(t, context = {}) {
  const previewUrl = new URL('./hardware-preview.js', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === previewUrl && specifier === './generated/enge-hardware.js')
        return nextResolve('data:text/javascript,export const createRenderer = () => ({render: () => true})', context);
      return nextResolve(specifier, context);
    },
  });
  const { enableHardwarePreview } = await import('./hardware-preview.js').finally(() => hooks.deregister());
  const element = () => Object.assign(new EventTarget(), {
    style: {}, classList: { add() {}, toggle() {}, remove() {} },
    append() {},
    setAttribute() {},
    getContext: () => ({ ...context, createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }) }),
  });
  const document = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: element,
    querySelector: () => ({ value: 'clean' }),
  });
  globalThis.document = document;
  t.after(() => { delete globalThis.document; });
  const module = { canvas: element(), sledPaintWideFrame: false };
  enableHardwarePreview(module, element(), { scale: 2 });
  return { module, document };
}

test('Quality 2× ignores time spent holding a wide frame in a background tab', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const { module, document } = await preview(t);

  module.sledWideGpuVisibility(true);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  now += 10_000;
  // The native renderer retains the old frame and doesn't submit one while hidden.
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  module.sledWideGpuVisibility(true);
  assert.equal(module.sledPaintWideFrame, false, 'the first foreground frame must not request a yield');

  now += 70;
  module.sledWideGpuVisibility(true);
  assert.equal(module.sledPaintWideFrame, true, 'a slow foreground frame still requests a yield');
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(module.sledPaintWideFrame, false, 'hiding the tab clears pending paint work');
});

test('HUD uploads cover only changed pixels and never leave stale pixels', async t => {
  const width = 684, height = 256, stride = 1024;
  const canvas = new Uint32Array(width * height);
  const uploads = [];
  const { module } = await preview(t, {
    clearRect() { canvas.fill(0); },
    putImageData(image, x, y, left = 0, top = 0, w = width, h = height) {
      uploads.push([left, top, w, h]);
      const words = new Uint32Array(image.data.buffer);
      for (let j = top; j < top + h; ++j) {
        const i = j * width + left;
        canvas.set(words.subarray(i, i + w), i + x + y * width);
      }
    },
  });
  const buffer = new ArrayBuffer(2097152);
  module.HEAPU8 = new Uint8Array(buffer);
  for (const offset of [0, 2]) {
    const before = new Uint16Array(buffer, offset, width * height);
    const stock = new Uint16Array(buffer, 1048576 + offset, stride * height);
    before.fill(0x4512);
    stock.fill(0x4512);
    const draw = changes => {
      stock.fill(0x4512);
      const expected = new Uint32Array(width * height);
      for (const [x, y, color] of changes) {
        stock[y * stride + x] = color;
        expected[y * width + x] = 0xff000000 | ((color >> 10 & 31) << 19) |
          ((color >> 5 & 31) << 11) | ((color & 31) << 3);
      }
      stock[width] = 0; // Padding must not leak into the second row.
      assert.ok(module.sledWideGpuCapture(0, 0, 0, 0, 0, 0, 0));
      module.sledWideGpuHud(before.byteOffset, stock.byteOffset, width);
      assert.deepEqual(canvas, expected);
    };
    draw([[0, 0, 0], [683, 255, 0x7fff], [23, 55, 0xc512]]);
    assert.deepEqual(uploads.pop(), [0, 0, width, height]);
    draw([[320, 128, 0x8000], [321, 128, 0x0001]]);
    assert.deepEqual(uploads.pop(), [320, 128, 2, 1]);
    draw([[22, 54, 31], [24, 56, 0x7c00]]);
    assert.deepEqual(uploads.pop(), [22, 54, 3, 3]);
    draw([]);
    assert.equal(uploads.length, 0);
  }
});
