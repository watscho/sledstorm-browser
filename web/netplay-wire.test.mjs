import assert from 'node:assert/strict';
import test from 'node:test';
import { isLost, leftCode, mirrorBufferLimit, orderedPackets, retryCode, sentPackets, sequencePacket } from './netplay-wire.js';

const numbers = packets => packets?.map(packet => new DataView(packet.buffer, packet.byteOffset).getUint32(0));

test('sent packets are numbered and handed out again from any one that is kept', () => {
  const sent = sentPackets({ packets: 4, bytes: 1000 });
  assert.deepEqual(sent.from(0), []);
  assert.equal(sent.from(1), undefined, 'a packet that was never sent');
  assert.deepEqual(sent.add(Uint8Array.of(7)), Uint8Array.of(0, 0, 0, 0, 7));
  sent.add(Uint8Array.of(8).buffer);
  assert.deepEqual(sent.from(0), [Uint8Array.of(0, 0, 0, 0, 7), Uint8Array.of(0, 0, 0, 1, 8)]);
  assert.deepEqual(numbers(sent.from(1)), [1]);
  assert.deepEqual(sent.from(2), []);
  assert.equal(sent.from(3), undefined);
  for (let i = 0; i < 4; i++) sent.add(Uint8Array.of(i));
  assert.deepEqual(numbers(sent.from(2)), [2, 3, 4, 5]);
  assert.equal(sent.from(1), undefined, 'the oldest ones make room');
});

test('the kept packets stay below their size limit, also after a large one', () => {
  const sent = sentPackets({ packets: 100, bytes: 100 });
  for (let i = 0; i < 5; i++) sent.add(new Uint8Array(26));
  assert.deepEqual(numbers(sent.from(2)), [2, 3, 4]);
  assert.equal(sent.from(1), undefined);
  assert.equal(sent.add(new Uint8Array(200)).length, 204, 'a packet over the limit is still sent');
  assert.deepEqual(sent.from(6), []);
  assert.equal(sent.from(5), undefined);
  sent.add(Uint8Array.of(1));
  assert.deepEqual(numbers(sent.from(6)), [6]);
});

test('numbers go on past the largest one', () => {
  const sent = sentPackets({ packets: 3, first: 0xfffffffe });
  for (let i = 0; i < 4; i++) sent.add(Uint8Array.of(i));
  assert.deepEqual(numbers(sent.from(0xffffffff)), [0xffffffff, 0, 1]);
  assert.deepEqual(numbers(sent.from(1)), [1]);
  assert.deepEqual(sent.from(2), []);
  assert.equal(sent.from(0xfffffffe), undefined);
  assert.equal(sent.from(3), undefined);
});

test('the ordered stream tells a damaged packet from one that is too far ahead', () => {
  const received = [];
  const stream = orderedPackets(payload => received.push(payload[0]));
  const packet = sequence => sequencePacket(sequence, Uint8Array.of(sequence));
  assert.equal(stream.next(), 0);
  assert.equal(stream.accept('text'), 'damaged');
  assert.equal(stream.accept(new Uint8Array(3)), 'damaged');
  assert.equal(stream.accept(packet(513)), 'ahead');
  assert.equal(stream.accept(packet(512)), 'taken');
  assert.equal(stream.accept(packet(1)), 'taken');
  assert.equal(stream.next(), 0);
  assert.equal(stream.accept(sequencePacket(2, new Uint8Array(mirrorBufferLimit))), 'ahead', 'no room to keep it');
  assert.equal(stream.accept(packet(0)), 'taken');
  assert.equal(stream.accept(packet(0)), 'taken', 'a second copy');
  assert.equal(stream.next(), 2);
  assert.deepEqual(received, [0, 1]);
});

test('a connection is lost only with a code that neither end chose', () => {
  for (const code of [1006, 1011, 1012, 1013, 1014, retryCode]) assert.equal(isLost(code), true, String(code));
  for (const code of [1000, 1001, 1002, 1005, 1007, 1008, 1009, leftCode, 4002]) assert.equal(isLost(code), false, String(code));
  // A browser that closes a tab gives no reason. A proxy that restarts says so.
  assert.equal(isLost(1001, ''), false);
  assert.equal(isLost(1001, 'CloudFlare WebSocket proxy restarting'), true);
  assert.equal(isLost(1000, 'Room expired'), false);
});
