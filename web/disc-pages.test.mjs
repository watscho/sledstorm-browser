import test from 'node:test';
import assert from 'node:assert/strict';
import { packDiscPages } from './disc-pages.js';

const MiB = 1024 * 1024;
function noise(size) {
  let state = 0x9e3779b9;
  return Uint8Array.from({ length: size }, () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state & 255;
  });
}

function compareRead(pages, bytes, position, length) {
  const expected = bytes.slice(position, position + length);
  const target = new Uint8Array(length + 6).fill(123);
  assert.equal(pages.read(target, 3, length, position), expected.length);
  assert.deepEqual(target.subarray(3, 3 + expected.length), expected);
  assert.ok(target.subarray(0, 3).every(x => x === 123));
  assert.ok(target.subarray(3 + expected.length).every(x => x === 123));
}

test('packed pages preserve mixed binary data, stereo extremes and a partial last page', () => {
  const bytes = new Uint8Array(2 * MiB + 2351);
  const samples = new Int16Array(bytes.buffer, 0, MiB / 2);
  for (let i = 0; i < samples.length; i++) {
    const width = Math.floor(i / 32) % 17;
    samples[i] = (samples[i - 2] ?? 0) + (width ? (i & 2 ? -1 : 1) * (1 << (width - 1)) : 0);
  }
  bytes.set(noise(MiB / 4), MiB);
  bytes.set([0, 128, 255, 127, 255, 127, 0, 128], 4092);
  bytes.set(noise(2351), 2 * MiB);
  const original = bytes.slice();
  const pages = packDiscPages(bytes);
  assert.ok(pages.byteLength < bytes.length * 0.75);
  assert.deepEqual(bytes, original);
  bytes.fill(0);
  compareRead(pages, original, 0, original.length);
  for (const pos of [0, 4095, 8192, 1, MiB - 5, MiB, 2 * MiB - 33, original.length - 1, original.length, original.length + 7])
    for (const length of [0, 1, 2352, 4097, 13121]) compareRead(pages, original, pos, length);
  for (let i = 0; i < 200; i++) compareRead(pages, original, (123457 * i) % original.length, 2352);
});

test('silent pages use bounded storage and support large nonsequential reads', () => {
  const bytes = new Uint8Array(MiB);
  const pages = packDiscPages(bytes);
  const size = pages.byteLength;
  assert.ok(size < MiB / 32);
  compareRead(pages, bytes, 2, MiB);
  compareRead(pages, bytes, 7001, 7001);
  assert.equal(pages.byteLength, size);
});

test('small and poorly compressible inputs keep the ordinary buffer', () => {
  for (const bytes of [new Uint8Array(), new Uint8Array(4096), noise(MiB)])
    assert.equal(packDiscPages(bytes), null);
  const nearlyRandom = noise(2 * MiB);
  // Sparse quiet samples cannot override the final size limit.
  for (let i = 0; i < 128; i++) nearlyRandom.fill(0, i * 16384 + 8192, i * 16384 + 8192 + 512);
  assert.equal(packDiscPages(nearlyRandom), null);
});

test('a view with a non-copying slice cannot retain its original storage in the tail', () => {
  const bytes = Buffer.alloc(MiB + 3);
  const pages = packDiscPages(bytes);
  bytes.fill(123);
  compareRead(pages, new Uint8Array(bytes.length), MiB - 1, 4);
});
