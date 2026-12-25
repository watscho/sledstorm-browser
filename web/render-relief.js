const OLDEST_PICTURE_MS = 55;

/**
 * Lets a busy computer leave out single pictures, so that its steps keep up
 * with the race. The console itself still runs every step.
 */
export function createRelief({ now = () => performance.now() } = {}) {
  let level = 0;
  let strainedSince = null;
  let lastHeld = -Infinity;
  return {
    /** `behind` counts the room's steps ahead of this computer; `late` is how long its next step is overdue. */
    update(behind, late) {
      if (behind < 12 && late < 60) strainedSince = null;
      else strainedSince ??= now();
      const needed = level ? behind > 8 || late > 20
        : behind >= 16 || (strainedSince !== null && now() - strainedSince >= 120);
      level = needed ? (behind >= 14 || late >= 60 ? 2 : 1) : 0;
      return level;
    },
    stop() {
      level = 0;
      strainedSince = null;
    },
    /** Whether to leave out the next picture. `age` belongs to the one on screen. */
    hold(age) {
      if (!level || age >= OLDEST_PICTURE_MS || now() - lastHeld < (level === 2 ? 65 : 120)) return false;
      lastHeld = now();
      return true;
    },
  };
}
