import assert from 'node:assert/strict';
import test from 'node:test';
import {createMotionPlayback} from '../web/motion-playback.js';

const pose = t => ({t, x:t, y:0});

test('a delayed second packet does not interrupt a launch after the car starts moving', () => {
  const motion = createMotionPlayback();
  motion.reset(pose(0), 0);
  motion.play(1, 0);
  const arrivals = new Set([10, 125, 135, 145, 185, 230, 285, 345, 410]);
  let firstMotion, last = 0;
  for (let wall = 5; wall <= 440; wall += 5) {
    if (arrivals.has(wall)) {
      const end = motion.latestTime + .060;
      motion.push(pose(end), [[end-.040,end-.040,0], [end-.020,end-.020,0]], wall);
    }
    const current = motion.read(wall).x;
    if (current > 0 && firstMotion === undefined) firstMotion = wall;
    if (firstMotion !== undefined) assert.ok(current > last, `car stopped at ${wall} ms`);
    last = current;
  }
  assert.ok(firstMotion >= 125 && firstMotion <= 180, 'use the real startup samples');
});

test('single stepping and a short terminal batch do not wait for a full playback buffer', () => {
  const motion = createMotionPlayback();
  motion.reset(pose(0), 0);
  motion.push(pose(.060), [[.020,.020,0],[.040,.040,0]], 5);
  assert.equal(motion.step().t, .050);
  motion.play(1, 10);
  motion.finish();
  assert.equal(motion.read(35).t, .060);
  assert.equal(motion.drained, true);
});

test('automatic laps cover a slow step reply using real poses, at every playback rate', () => {
  for (const rate of [.25, .5, 1, 2, 4]) {
    const m = createMotionPlayback();
    m.reset(pose(0), 0);
    m.play(rate, 0, true);
    let due = null, ticks = 0, delayed = false, last = 0, started = false;
    for (let wall = 0; wall <= 2500; wall += 5) {
      if (due !== null && wall >= due) {
        const rows = [];
        for (let i = 1; i <= ticks; i++) {
          const t = m.latestTime + .020 * i;
          rows.push([t, t, 0]);
        }
        m.push(pose(rows.at(-1)[0]), rows, wall);
        due = null;
      }
      const p = m.read(wall);
      if (started) assert.ok(p.x > last, `frozen at ${rate}x, ${wall} ms`);
      started ||= p.x > 0;
      assert.ok(p.x <= m.latestTime);
      last = p.x;
      if (due === null && m.buffered + 1e-7 < m.targetLead) {
        const slow = started && !delayed;
        if (slow) delayed = true;
        due = wall + (slow ? 600 : 10);
        ticks = Math.ceil(Math.max(.060 * rate, Math.min(.18 * rate, m.targetLead - m.buffered)) / .020);
      }
    }
    assert.ok(delayed && last > 2 * rate);
    m.pause(2500);
    m.reset(pose(0), 2500);
    m.play(1, 2500, false);
    assert.ok(m.targetLead < .2, 'manual control keeps its low-latency buffer');
  }
});
