import assert from 'node:assert/strict';
import test from 'node:test';
import { createLead, leadLimit } from './netplay-lead.js';

const stepTime = 20;

/**
 * Play one guest against a room over a simulated route and record every step.
 * The room can pause before a step. A room that gets busy some milliseconds
 * before that step notices pads from then on only when it goes on. An outage
 * holds back both directions.
 */
function race({ up = 40, down = 40, jitter = 0, cost = 4, steps = 600, first = 100, pause, outage, event = () => ({}) } = {}) {
  let time = 1000;
  let seed = 7;
  const random = () => (seed = seed * 48271 % 0x7fffffff) / 0x7fffffff;
  const lead = createLead({ now: () => time });
  const roomStart = time - first * stepTime + 60;
  const reports = [];
  const played = [];
  let delivered = 0;
  let spike = 0;
  let confirmed = first;
  const roomAt = step => roomStart + step * stepTime + (step >= pause?.step ? pause.ms : 0);
  const within = (at, from, until) => (at > from && at < until ? until : at);
  const arrives = at => (outage ? within(at, roomAt(outage.step), roomAt(outage.step) + outage.ms) : at);
  const notices = at => (pause?.busy ? within(at, roomAt(pause.step) - pause.ms - pause.busy, roomAt(pause.step)) : at);
  const receive = () => {
    while (arrives(roomAt(confirmed) + down) <= time) confirmed++;
    while (reports.length && reports[0].at <= time) {
      const { step, margin } = reports.shift();
      lead.report(step, margin);
    }
  };
  const read = () => {
    const step = first + played.length;
    const mode = lead.sampled(step);
    // The route keeps the order of the pads.
    delivered = Math.max(delivered, arrives(time + up + random() * jitter + spike));
    spike = 0;
    const margin = roomAt(step) - notices(delivered);
    // The room answers once a step, and only for the last of its late pads.
    const at = arrives(roomAt(step + Math.max(0, Math.ceil(-margin / stepTime))) + down);
    if (margin < 0 && reports.at(-1)?.at === at) reports.pop();
    if (mode) reports.push({ step, margin: Math.max(-512, Math.min(Math.floor(margin), 511)), at });
    played.push({ step, time, mode, margin, ahead: roomAt(step) - time });
  };
  const readByClock = () => {
    receive();
    while (lead.due(first + played.length, confirmed)) read();
  };
  for (let step = first; step < first + steps; step++) {
    const change = event(step, { lead, time }) ?? {};
    if (change.up !== undefined) up = change.up;
    if (change.busy) time += change.busy;
    if (change.spike) spike = change.spike;
    readByClock();
    const due = lead.wait(step);
    if (due > 0) time += due;
    // A guest that follows the room needs its version of the step first.
    else if (due === undefined) time = Math.max(time, arrives(roomAt(step) + down));
    // One that runs ahead waits only when it has not heard from the room for long.
    if (due !== undefined) time = Math.max(time, arrives(roomAt(step - leadLimit) + down));
    readByClock();
    if (step === first + played.length) read();
    const pad = played[step - first];
    pad.lag = -lead.wait(step);
    pad.age = time - pad.time;
    time += change.cost ?? cost;
  }
  return { lead, played, after: count => played.slice(count, steps) };
}
const late = list => list.filter(({ margin }) => margin < 0).length / list.length;
const gaps = list => list.slice(1).map(({ time }, i) => time - list[i].time);

test('a guest measures the route and then plays its own pads just ahead of the room', () => {
  for (const [up, down] of [[1, 1], [20, 20], [40, 40], [75, 75], [30, 120], [150, 100]]) {
    const { played, after } = race({ up, down });
    assert.equal(played[0].mode, 1);
    assert.ok(played.findIndex(({ mode }) => mode === 2) < 50, `${up}/${down}`);
    for (const { mode, margin } of after(60)) {
      assert.equal(mode, 2);
      assert.ok(margin >= 4 && margin <= 10, `${up}/${down}: ${margin}`);
    }
    for (const gap of gaps(after(60))) assert.ok(gap > 19 && gap < 21, `${up}/${down}: ${gap}`);
  }
});

test('ordinary jitter delays few pads and rare spikes do not move the guest', () => {
  const jittery = race({ jitter: 25, steps: 1500 }).after(100);
  assert.ok(late(jittery) < 0.05, String(late(jittery)));
  assert.ok(jittery.every(({ ahead }) => ahead < 90));
  const spikes = race({ steps: 1500, event: step => ({ spike: step % 200 === 150 ? 120 : 0 }) }).after(200);
  assert.ok(late(spikes) < 0.04, String(late(spikes)));
  assert.ok(spikes.every(({ ahead }) => ahead < 65), String(Math.max(...spikes.map(({ ahead }) => ahead))));
});

test('a slower route is met within a second and a faster one without a pause', () => {
  const slower = race({ steps: 900, event: step => (step === 400 ? { up: 75 } : {}) });
  assert.ok(late(slower.after(300)) < 0.03, String(late(slower.after(300))));
  assert.equal(late(slower.after(350)), 0);
  const faster = race({ up: 75, steps: 1500, event: step => (step === 400 ? { up: 40 } : {}) });
  assert.equal(late(faster.after(100)), 0);
  assert.ok(faster.after(900).every(({ margin }) => margin < 12));
  assert.ok(gaps(faster.after(100)).every(gap => gap < 24), String(Math.max(...gaps(faster.after(100)))));
});

test('a guest that starts steps late sends its pads earlier', () => {
  const busy = race({ steps: 1500, event: step => ({ cost: step % 5 ? 4 : 32 }) }).after(200);
  assert.ok(late(busy) < 0.02, String(late(busy)));
  assert.ok(busy.every(({ mode, ahead }) => mode === 2 && ahead < 75));
  const calm = race({ steps: 2000, event: step => ({ cost: step % 5 || step > 700 ? 4 : 32 }) }).after(1500);
  assert.ok(calm.every(({ margin }) => margin < 10));
});

test('after a pause of the room a guest still plays its pads at once and soon runs less far ahead', () => {
  for (const [up, down] of [[10, 10], [40, 40], [75, 75]]) for (const ms of [60, 300, 900, 1500]) for (const busy of [0, 2, 20]) {
    const { after } = race({ up, down, steps: 1500, pause: { step: 700, ms, busy } });
    const name = `${up}/${down}, ${ms} ms${busy ? `, busy ${busy} ms before` : ''}`;
    assert.equal(late(after(100)), 0, name);
    assert.ok(after(100).every(({ mode, age }) => mode === 2 && age < 20), `${name}: ${Math.max(...after(100).map(({ age }) => age))}`);
    for (const [from, most] of [[720, 60], [780, 15]]) {
      const margin = Math.max(...after(from).map(pad => pad.margin));
      assert.ok(margin < most, `${name}, step ${from}: ${margin}`);
    }
    // Meanwhile the race goes on at half speed or more.
    const resumed = after(600).filter(({ step }) => step > 730);
    assert.ok(Math.max(...gaps(resumed)) <= 2 * stepTime + 1, `${name}: ${Math.max(...gaps(resumed))}`);
    // The steps that waited for the room make up only the time that the reports could not name.
    const overdue = after(100).filter(({ lag }) => lag >= 60).length;
    assert.ok(overdue <= leadLimit, `${name}: ${overdue}`);
  }
});

test('a guest keeps its place while the route is silent', () => {
  for (const ms of [200, 600, 900]) {
    const { after } = race({ steps: 1200, outage: { step: 700, ms } });
    assert.ok(after(100).every(({ mode }) => mode === 2), String(ms));
    // The pads of the outage came too late. Later ones are in time again.
    assert.equal(late(after(610 + ms / stepTime)), 0, String(ms));
    assert.ok(after(800).every(({ margin }) => margin < 15), String(ms));
  }
});

test('a computer that cannot keep up still sends its pads in time', () => {
  // The steps start later and later, by up to half a second here.
  const { played, after } = race({ steps: 1000, event: step => ({ cost: step < 200 ? 4 : 20.6 }) });
  assert.ok(played[999].lag > 400, String(played[999].lag));
  assert.ok(late(after(300)) < 0.02, String(late(after(300))));
  assert.ok(after(60).every(({ mode, ahead }) => mode === 2 && ahead < 70));
});

test('a guest that moves ahead of the room plays its pads from the first one in time', () => {
  const { played } = race();
  const first = played.findIndex(({ mode }) => mode === 2);
  assert.ok(played[first].margin >= 0 && played[first].margin <= 6 + stepTime, String(played[first].margin));
  assert.ok(played.slice(0, first).every(({ mode }) => mode === 1));
  assert.ok(played.slice(first).every(({ mode, margin }) => mode === 2 && margin >= 0));
});

test('stopping, a new count of steps and missing reports start over', () => {
  for (const interrupt of [
    lead => lead.stop(),
    lead => assert.equal(lead.sampled(5), 1),
  ]) {
    const { lead } = race();
    assert.notEqual(lead.wait(700), undefined);
    interrupt(lead);
    assert.equal(lead.wait(700), undefined);
  }
  let time = 0;
  const lead = createLead({ now: () => time });
  for (let step = 0; step < 60; step++) {
    time = step * stepTime;
    lead.sampled(step);
    if (step > 3) lead.report(step - 3, 10);
  }
  assert.notEqual(lead.wait(60), undefined);
  time += 1500;
  assert.equal(lead.sampled(60), 2);
  time += 1500;
  assert.equal(lead.sampled(61), 1);
  assert.equal(lead.wait(62), undefined);
  assert.equal(lead.due(62, 62), false);
  // A report for a step that this count does not hold means nothing.
  lead.report(1000, 5);
  lead.report(61 - 64, 5);
  assert.equal(lead.wait(62), undefined);
});
