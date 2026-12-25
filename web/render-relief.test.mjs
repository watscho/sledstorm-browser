import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelief } from './render-relief.js';

/** Follows a computer that draws a picture every 40 ms and reports how many it left out. */
function follow({ behind = 0, late = 0 }, pictures) {
  let time = 0, drawn = -40, left = 0, inRow = 0, longest = 0;
  const relief = createRelief({ now: () => time });
  for (let i = 0; i < pictures; ++i, time += 40) {
    relief.update(behind, late);
    if (relief.hold(time - drawn)) {
      ++left;
      longest = Math.max(longest, ++inRow);
    } else {
      drawn = time;
      inRow = 0;
    }
  }
  return { left, longest };
}

test('a computer that keeps up draws every picture', () => {
  assert.equal(follow({}, 50).left, 0);
  assert.equal(follow({ behind: 11, late: 59 }, 50).left, 0);
});

test('a computer whose own steps run late leaves out single pictures', () => {
  const { left, longest } = follow({ late: 80 }, 50);
  assert.equal(longest, 1);
  assert.ok(left >= 20 && left <= 25, `left out ${left}`);
});

test('a computer that falls behind the room leaves out more pictures the further it is', () => {
  const near = follow({ behind: 12 }, 60), far = follow({ behind: 20 }, 60);
  assert.equal(near.longest, 1);
  assert.equal(far.longest, 1);
  assert.ok(near.left >= 12 && near.left < far.left && far.left <= 30, `${near.left}, ${far.left}`);
});

test('one late moment leaves the picture alone', () => {
  let time = 0;
  const relief = createRelief({ now: () => time });
  for (const late of [100, 80, 60, 40, 20, 0]) {
    assert.equal(relief.update(0, late), 0);
    assert.equal(relief.hold(40), false);
    time += 20;
  }
});

test('relief lasts until the computer has caught up', () => {
  let time = 0;
  const relief = createRelief({ now: () => time });
  assert.equal(relief.update(0, 60), 0);
  time += 120;
  assert.equal(relief.update(0, 60), 2);
  assert.equal(relief.update(0, 30), 1);
  assert.equal(relief.update(0, 20), 0);
  assert.equal(relief.update(16, 0), 2);
  assert.equal(relief.update(9, 0), 1);
  assert.equal(relief.update(8, 0), 0);
});

test('stopping takes effect at once and forgets earlier strain', () => {
  let time = 0;
  const relief = createRelief({ now: () => time });
  relief.update(16, 0);
  assert.equal(relief.hold(40), true);
  relief.stop();
  time += 500;
  assert.equal(relief.hold(40), false);
  assert.equal(relief.update(12, 0), 0);
});
