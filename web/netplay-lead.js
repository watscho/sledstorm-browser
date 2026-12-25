// The PAL console runs 50 steps a second.
const stepTime = 20;
const window = 100;
const firstReports = 12;
const spare = 6;
/** How many steps a guest may run past the last confirmed one, for the route and for an outage. */
export const leadLimit = 30;

const share = (values, part) => Float64Array.from(values).sort()[Math.floor(values.length * part)] ?? 0;
const remember = (values, value) => { if (values.push(value) > window) values.shift(); };

/**
 * Tells a guest when to read the pad for each step, so that it reaches the
 * room just before the room gets there. The guest can then play that pad at
 * once. All times are in milliseconds.
 */
export function createLead({ now = () => performance.now() } = {}) {
  let pads, routes, delays, start, last, reportedAt, resumedAt;

  function stop() {
    pads = new Array(64);
    routes = [];
    delays = [];
    start = last = undefined;
    resumedAt = -Infinity;
  }
  stop();

  /** Leave room for the slowest routes and for pads that this computer reads late. */
  const target = () => share(routes, 0.05) - spare - Math.min(Math.max(share(delays, 0.9), 0), stepTime);

  /** How long until this step's time. Undefined while following the room. */
  const wait = step => (start === undefined ? undefined : start + step * stepTime - now());

  return {
    /** The pad for this step was read. 1: only time it. 2: play it at once. */
    sampled(step) {
      const time = now();
      if (step !== last + 1 || time - reportedAt > 2000) {
        stop();
        reportedAt = time;
      }
      last = step;
      pads[step % pads.length] = { step, time };
      if (start === undefined) return 1;
      const delay = time - start - step * stepTime;
      // The room is already past the first steps.
      if (!delays.length && delay > spare) return 1;
      remember(delays, delay);
      // Move closer to the room again with nearly even steps, and at no less
      // than half speed. Time that this step has already lost costs no wait.
      const excess = target() - start;
      if (excess > 0) start += Math.min(excess, Math.max(0.5, Math.min(excess / 10, stepTime), delay));
      return 2;
    },
    /** The pad for this step reached the room this long before the room's own step. */
    report(step, margin) {
      const pad = pads[step % pads.length];
      if (pad?.step !== step) return;
      reportedAt = now();
      const route = pad.time + margin - step * stepTime;
      // No pad beats the fastest route. The room has paused instead, and runs
      // every later step by that much later. What the routes differ by stays.
      const pause = route - Math.max(...routes);
      if (pause > stepTime / 2) {
        routes = routes.map(known => known + pause);
        resumedAt = reportedAt;
      } else if (pad.time < resumedAt) {
        // A busy room notices only afterwards which pads came meanwhile.
        return;
      }
      remember(routes, route);
      if (routes.length >= firstReports) start = Math.min(start ?? Infinity, target());
    },
    wait,
    /** Whether to read this step's pad now. One read beyond the limit would only grow old. */
    due: (step, confirmed) => step - confirmed < leadLimit && wait(step) < 1,
    stop,
  };
}
