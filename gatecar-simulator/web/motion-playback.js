// The physics trace contains a measured position every four 5 ms ticks.
// Keep coordinates in simulator space: conversion to Three.js belongs in the view.
const TRACE_PERIOD = 0.020;
const MANUAL_STEP_S = 0.050;
const EPS = 1e-7;
const clockNow = () => performance.now();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lerp = (a, b, f) => a + (b - a) * f;
const finite = Number.isFinite;
const nearestAngle = (from, to) => to - 360 * Math.floor((to - from + 180) / 360);

// Internal rows: [simulation seconds, x, y, yaw degrees, steer degrees, height, pitch, gap].
function statePose(s) {
  if (!s || !finite(s.t) || !finite(s.x) || !finite(s.y)) return null;
  return [s.t, s.x, s.y, s.yaw_deg ?? 0, s.steer_deg ?? 0,
    s.terrain_visual_height ?? 0, s.terrain_visual_pitch_deg ?? 0, false];
}

/** reset snaps, pause freezes, finish drains the queue. read/step return a reused pose.
 *  All public times are simulation seconds, except the optional wall-clock arguments (ms). */
export function createMotionPlayback() {
  let rows = [], head = 0, time = 0, rate = 1, lastWall = null;
  let playing = false, priming = true, ended = false, automatic = false;
  let recentWait = 0;
  let arrival = null, meanGap = null, jitter = 0;
  const output = {t:0, x:0, y:0, yaw_deg:0, steer_deg:0, terrain_visual_height:0, terrain_visual_pitch_deg:0};
  const last = () => rows[rows.length - 1];
  const buffered = () => rows.length ? Math.max(0, last()[0] - time) : 0;
  // Size the cushion in wall time. At 4x the producer must supply four times as
  // many simulation seconds to cover the same arrival jitter.
  function targetLead() {
    const typical = 1.2 * (meanGap ?? 0) + 2 * jitter;
    // An automatic lap can compute further ahead than a manually driven car.
    // Retain headroom for occasional slow replies even after several fast ones.
    return rate * (automatic ? clamp(Math.max(typical, 1.25 * recentWait), .70, 1.20)
                             : clamp(typical, .140, .320));
  }

  function moveTo(next, stopAtGap = false) {
    while (head + 1 < rows.length && rows[head + 1][0] <= next + EPS) {
      if (stopAtGap && rows[head + 1][7]) break;
      head++;
    }
    if (stopAtGap && rows[head + 1]?.[7]) next = Math.min(next, Math.max(time, rows[head][0]));
    time = next;
    // Keep one bracketing row; don't shift the array on each animation frame.
    if (head >= 128 && head * 2 >= rows.length) {
      rows = rows.slice(head);
      head = 0;
    }
  }

  function advance(now) {
    if (!finite(now) || (lastWall !== null && now <= lastWall)) return;
    const elapsed = lastWall === null ? 0 : (now - lastWall) / 1000;
    lastWall = now;
    // A suspended tab / sleeping PC must not consume time spent away.
    if (!playing || !rows.length || elapsed > 0.5) return;
    const lead = buffered(), target = targetLead();
    // Collect a full cushion before the first moving frame or after an underrun.
    // A single short packet can arrive well before the rest of the startup work.
    if (priming && !ended && lead + EPS < target) return;
    priming = false;
    // Only ease off near starvation. During normal running a second on the
    // clock is exactly rate simulation seconds, regardless of packet cadence.
    const pace = ended ? 1 : clamp(0.84 + 0.16 * lead / (target * 0.4), 0.84, 1);
    let next = Math.min(last()[0], time + Math.min(elapsed, 0.12) * rate * pace);
    if (last()[0] - next <= EPS) {
      next = last()[0];
      if (ended) playing = false;
      else priming = true;
    }
    moveTo(next);
  }

  function sample() {
    if (!rows.length) return null;
    const a = rows[head], b = rows[head + 1];
    // If history really was lost, hold the last known pose across the hole.
    // Joining the two endpoints by a straight line can take the car off the road.
    const f = b && !b[7] ? clamp((time - a[0]) / (b[0] - a[0]), 0, 1) : 0;
    output.t = time;
    output.x = f ? lerp(a[1], b[1], f) : a[1];
    output.y = f ? lerp(a[2], b[2], f) : a[2];
    output.yaw_deg = f ? lerp(a[3], b[3], f) : a[3];
    output.steer_deg = f ? lerp(a[4], b[4], f) : a[4];
    output.terrain_visual_height = f ? lerp(a[5], b[5], f) : a[5];
    output.terrain_visual_pitch_deg = f ? lerp(a[6], b[6], f) : a[6];
    return output;
  }

  function read(now = clockNow()) {
    advance(now);
    return sample();
  }

  function ticksForStep(tickSeconds) {
    // The paused display may be between physics ticks. Request just the
    // missing trajectory; step() leaves any fraction of the last tick queued.
    return Math.max(0, Math.ceil((MANUAL_STEP_S - buffered() - EPS) / tickSeconds));
  }

  function step(dt = MANUAL_STEP_S) {
    // Manual stepping is relative to the displayed car, even when a request
    // has already computed several more ticks. Never spend wall time here.
    playing = false;
    priming = true;
    if (rows.length && finite(dt) && dt > 0) moveTo(Math.min(last()[0], time + dt), true);
    return sample();
  }

  function reset(s, now = clockNow()) {
    const p = statePose(s);
    rows = p ? [p] : [];
    head = 0;
    time = p ? p[0] : 0;
    lastWall = now;
    playing = ended = automatic = false;
    recentWait = 0;
    priming = true;
    arrival = meanGap = null;
    jitter = 0;
  }

  function push(s, poses, now = clockNow()) {
    const end = statePose(s);
    if (!end || ended) return;
    if (!rows.length) {
      // With no starting state there is no earlier pose we can display.
      rows.push(end);
      time = end[0];
      lastWall = now;
      return;
    }
    const start = last();
    if (end[0] <= start[0] + EPS) return; // duplicate, overlap or stale response
    // Don't apply wall time that preceded this packet to its new samples.
    advance(now);
    if (arrival !== null && now > arrival) {
      const gap = (now - arrival) / 1000;
      if (automatic && playing) recentWait = Math.max(.95 * recentWait, Math.min(1, gap));
      if (gap < 0.5) {
        if (meanGap !== null) jitter += 0.18 * (Math.abs(gap - meanGap) - jitter);
        meanGap = meanGap === null ? gap : lerp(meanGap, gap, 0.15);
      }
    }
    arrival = now;
    end[3] = nearestAngle(start[3], end[3]);

    const timed = Array.isArray(poses) && poses.length > 0;
    const delta = Array.isArray(s.trace_delta);
    const src = timed ? poses : (delta ? s.trace_delta : s.trace) ?? [];
    // Full snapshots may only carry the tail of the recorded trace. The cursor
    // is a count, and point zero was captured at t=.020 rather than t=0.
    const traceEnd = s.trace_end ?? Math.floor((end[0] + EPS) / TRACE_PERIOD);
    const first = delta ? s.trace_start ?? traceEnd - src.length : traceEnd - src.length;
    const sampleTime = timed ? i => src[i][0] : i => (first + i + 1) * TRACE_PERIOD;
    // A full or retransmitted trace can contain thousands of old points.
    let lo = 0, hi = src.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (sampleTime(mid) <= start[0] + EPS) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < src.length; i++) {
      const t = sampleTime(i), v = src[i];
      if (t >= end[0] - EPS) break; // the snapshot below is the exact endpoint
      const k = timed ? 1 : 0, x = v[k], y = v[k + 1], prev = last();
      if (!finite(t) || !finite(x) || !finite(y) || t <= prev[0] + EPS) continue;
      const f = (t - start[0]) / (end[0] - start[0]);
      const refYaw = lerp(start[3], end[3], f);
      let yaw;
      if (timed && finite(v[3])) {
        yaw = v[3];
      } else {
        // Older servers send XY only. Get orientation from the local tangent;
        // choose its forward or reverse direction nearest the preceding body
        // yaw, including when one batch covers a whole bend or even a loop.
        const next = src[i + 1];
        const dx = (next ? next[k] : end[1]) - prev[1], dy = (next ? next[k + 1] : end[2]) - prev[2];
        yaw = refYaw;
        if (Math.abs(dx) + Math.abs(dy) > 1e-7) {
          yaw = nearestAngle(prev[3], Math.atan2(dy, dx) * 180 / Math.PI);
          if (Math.abs(yaw - prev[3]) > 90) yaw += 180;
        }
      }
      rows.push([t, x, y, nearestAngle(prev[3], yaw),
        timed && finite(v[4]) ? v[4] : lerp(start[4], end[4], f),
        timed && finite(v[5]) ? v[5] : lerp(start[5], end[5], f),
        timed && finite(v[6]) ? v[6] : lerp(start[6], end[6], f),
        t - prev[0] > TRACE_PERIOD + EPS]);
    }
    const prev = last();
    end[3] = nearestAngle(prev[3], end[3]);
    end[7] = end[0] - prev[0] > TRACE_PERIOD + EPS;
    rows.push(end);
  }

  function play(newRate = 1, now = clockNow(), automaticLap = false) {
    advance(now);
    automatic = automaticLap;
    if (finite(newRate) && newRate > 0) rate = newRate;
    if (!playing) {
      playing = true;
      priming = true;
      arrival = now;
      meanGap = null;
      jitter = 0;
      recentWait = 0;
    }
  }

  function pause(now = clockNow()) {
    advance(now);
    playing = false;
  }

  function finish() {
    ended = true;
    if (buffered() <= EPS) playing = false;
  }

  return {
    reset, play, push, read, ticksForStep, step, pause, finish,
    get time() { return time; },
    get latestTime() { return last()?.[0] ?? 0; },
    get buffered() { return buffered(); },
    get targetLead() { return targetLead(); },
    get drained() { return buffered() <= EPS; },
  };
}
