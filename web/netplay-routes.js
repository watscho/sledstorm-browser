import { sequenceBytes } from './netplay-wire.js';

// A copy can trail the first one by a long stall. Packets come about 100 times a second.
const remembered = 1024;
const longestMs = 4000;
const stallMs = 100;

/** Counts durations in steps of one millisecond, so that a whole session takes constant memory. */
function durations() {
  const counts = new Uint32Array(longestMs + 1);
  let count = 0;
  let max = 0;
  const rank = share => {
    let left = Math.ceil(count * share);
    for (let ms = 0; ms < longestMs; ms++) if ((left -= counts[ms]) <= 0) return ms;
    return Math.round(max);
  };
  return {
    add(ms) {
      counts[Math.min(Math.max(Math.round(ms), 0), longestMs)]++;
      count++;
      max = Math.max(max, ms);
    },
    summary: () => (count ? { count, p50: rank(0.5), p95: rank(0.95), max: Math.round(max) } : null),
  };
}

/**
 * Measures the routes that carry copies of the same numbered packets. It only
 * watches: what arrives, wins and is delivered is decided elsewhere. A report
 * holds numbers and the names of routes, nothing from a packet.
 */
export function createRouteStats({ now = () => performance.now() } = {}) {
  const started = now();
  const routes = {};
  const recent = new Array(remembered);
  const gaps = durations();
  let newest;
  let packets = 0;
  let contested = 0;
  let stalls = 0;
  let deliveredAt;
  const known = name => routes[name] ??= { open: false, opened: 0, first: 0, later: 0, skipped: 0,
    behind: durations(), roundTrip: durations() };

  return {
    opened(name) {
      const route = known(name);
      route.open = true;
      route.opened++;
    },
    closed(name) { known(name).open = false; },
    /** A copy was left out because this side's buffer for the route was full. */
    skipped(name) { known(name).skipped++; },
    roundTrip(name, ms) { known(name).roundTrip.add(ms); },
    /** A copy came in, whether or not it is the first one of its packet. */
    arrived(name, packet) {
      if (!(packet instanceof ArrayBuffer || ArrayBuffer.isView(packet)) || packet.byteLength < sequenceBytes) return;
      const sequence = new DataView(packet.buffer ?? packet, packet.byteOffset ?? 0, sequenceBytes).getUint32(0);
      const route = known(name);
      const ahead = newest === undefined ? 1 : (sequence - newest) | 0;
      if (ahead <= -remembered) {
        route.later++;
        return;
      }
      if (ahead > 0) newest = sequence;
      const time = now();
      const first = recent[sequence % remembered];
      if (first?.sequence !== sequence) {
        recent[sequence % remembered] = { sequence, time, route, contested: false };
        packets++;
        return;
      }
      if (!first.contested) {
        first.contested = true;
        first.route.first++;
        contested++;
      }
      route.later++;
      route.behind.add(time - first.time);
    },
    /** The next packet in order was handed on. */
    delivered() {
      const time = now();
      if (deliveredAt !== undefined) {
        gaps.add(time - deliveredAt);
        if (time - deliveredAt > stallMs) stalls++;
      }
      deliveredAt = time;
    },
    report() {
      const summary = gaps.summary();
      return {
        seconds: Math.round((now() - started) / 100) / 10, packets, contested,
        gaps: summary && { ...summary, stalls },
        routes: Object.fromEntries(Object.entries(routes).map(([name, { behind, roundTrip, ...counts }]) =>
          [name, { ...counts, behindMs: behind.summary(), roundTripMs: roundTrip.summary() }])),
      };
    },
  };
}
