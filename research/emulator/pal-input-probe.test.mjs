import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sampleSteering } from './pal-input-probe.mjs';

function racing() {
  const ram = new Uint8Array(new ArrayBuffer(0x200000 + 8), 8);
  const words = new DataView(ram.buffer, ram.byteOffset);
  words.setUint32(0xd6980, 1, true);
  words.setUint32(0xd6a10, 4, true);
  words.setUint32(0xdb198, 100, true);
  ram.set([128, 90], 0xec260);
  ram.set([0, 128], 0xdac58);
  for (let i = 0; i < 4; i++) {
    ram.set([65, 90, [127, 223, 255, 95][i]], 0xec262 + 8 * i);
    ram.set([0, 65, [95, 255, 127, 223][i]], 0xdac5a + 8 * i);
    ram.set([1, 4, 2, 0, i, 0, 0, 0, [17, 33, 161, 129][i]], 0xda9f8 + 20 * i);
    ram[0xc43ac + 28 * i] = [32, 128, 4, 160][i];
  }
  return ram;
}

test('reads independent PAL stages in seat order, masks unrelated buttons and leaves RAM intact', () => {
  const ram = racing();
  const saved = ram.slice();
  const row = sampleSteering(ram);
  assert.deepEqual(row.serial, [128, 32, 0, 160]);
  assert.deepEqual(row.raw, [160, 0, 128, 32]);
  assert.deepEqual(row.held, [0, 32, 160, 128]);
  assert.deepEqual(row.game, [32, 128, 0, 160]);
  assert.deepEqual(ram, saved);
});

test('rejects short views, inactive races and incomplete or misidentified controller records', () => {
  assert.equal(sampleSteering(racing().subarray(0, 64)), null);
  for (const address of [0xd6980, 0xd6a10, 0xc3ca0, 0xc34e0, 0xdb198, 0xec260,
    0xec263, 0xdac59, 0xdac73, 0xdaa0c, 0xdaa38]) {
    const ram = racing();
    ram[address] = ram[address] ? 0 : 1;
    assert.equal(sampleSteering(ram), null, address.toString(16));
  }
});

test('checks exactly four racer records independently of the steering fields', () => {
  const ram = racing();
  const first = sampleSteering(ram).racerHash;
  assert.ok(Number.isInteger(first));
  for (const address of [0xdae20, 0xdae20 + 4 * 0x530 - 1]) {
    ram[address]++;
    assert.notEqual(sampleSteering(ram).racerHash, first);
    ram[address]--;
  }
  ram[0xdae20 + 4 * 0x530]++;
  ram[0xc43ac] = 128;
  assert.equal(sampleSteering(ram).racerHash, first);
});
