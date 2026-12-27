import assert from 'node:assert/strict';
import test from 'node:test';
import { createRouteStats } from './netplay-routes.js';
import { sequencePacket } from './netplay-wire.js';

const packet = (sequence, size = 1) => sequencePacket(sequence, new Uint8Array(size));
function clocked() {
  let time = 1000;
  const stats = createRouteStats({ now: () => time });
  return { stats, at: ms => { time = 1000 + ms; } };
}

test('the first copy of a packet wins and later copies say how far behind their route was', () => {
  const { stats, at } = clocked();
  for (const route of ['primary', 'separate', 'fallback']) stats.opened(route);
  stats.arrived('separate', packet(7));
  at(30); stats.arrived('primary', packet(7));
  at(45); stats.arrived('fallback', packet(7));
  at(50); stats.arrived('primary', packet(8));
  at(52); stats.arrived('separate', packet(8));
  // Nothing competes with a packet that only one route carries.
  at(60); stats.arrived('primary', packet(9, 4096));
  const { packets, contested, routes } = stats.report();
  assert.deepEqual([packets, contested], [3, 2]);
  assert.deepEqual([routes.primary.first, routes.primary.later], [1, 1]);
  assert.deepEqual([routes.separate.first, routes.separate.later], [1, 1]);
  assert.deepEqual([routes.fallback.first, routes.fallback.later], [0, 1]);
  assert.deepEqual(routes.primary.behindMs, { count: 1, p50: 30, p95: 30, max: 30 });
  assert.equal(routes.separate.behindMs.p50, 2);
  assert.equal(routes.fallback.behindMs.p50, 45);
});

test('a wrapped sequence number and a copy older than the memory keep the counts right', () => {
  const { stats, at } = clocked();
  stats.arrived('primary', packet(0xffffffff));
  stats.arrived('primary', packet(0));
  at(5); stats.arrived('separate', packet(0xffffffff)); stats.arrived('separate', packet(0));
  assert.equal(stats.report().contested, 2);
  for (let sequence = 1; sequence <= 3000; sequence++) stats.arrived('primary', packet(sequence));
  // Its first copy is forgotten: it is late, and nobody knows by how much.
  at(900); stats.arrived('separate', packet(1));
  const { packets, routes } = stats.report();
  assert.equal(packets, 3002);
  assert.equal(routes.separate.first, 0);
  assert.equal(routes.separate.later, 3);
  assert.equal(routes.separate.behindMs.count, 2);
  stats.arrived('primary', new Uint8Array(3));
  stats.arrived('primary', 'text');
  assert.equal(stats.report().packets, 3002);
});

test('gaps between deliveries and round trips are summarized by nearest rank', () => {
  const { stats, at } = clocked();
  assert.equal(stats.report().gaps, null);
  let time = 0;
  for (let step = 0; step < 100; step++) { at(time); stats.delivered(); time += step < 95 ? 20 : 150; }
  const { gaps } = stats.report();
  assert.deepEqual(gaps, { count: 99, p50: 20, p95: 20, max: 150, stalls: 4 });
  stats.opened('primary');
  for (let ms = 1; ms <= 100; ms++) stats.roundTrip('primary', ms);
  assert.deepEqual(stats.report().routes.primary.roundTripMs, { count: 100, p50: 50, p95: 95, max: 100 });
  stats.roundTrip('primary', 60_000);
  assert.equal(stats.report().routes.primary.roundTripMs.max, 60_000);
});

test('a route tells whether it is open, how often it opened and which copies were left out', () => {
  const { stats, at } = clocked();
  stats.opened('separate'); stats.closed('separate'); stats.opened('separate');
  stats.skipped('separate');
  stats.opened('fallback'); stats.closed('fallback');
  at(2500);
  const report = stats.report();
  assert.equal(report.seconds, 2.5);
  assert.deepEqual(report.routes.separate, { open: true, opened: 2, first: 0, later: 0, skipped: 1, behindMs: null, roundTripMs: null });
  assert.equal(report.routes.fallback.open, false);
  assert.equal(report.routes.primary, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});
