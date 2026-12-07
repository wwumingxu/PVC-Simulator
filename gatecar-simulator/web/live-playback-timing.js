// Only live screen presentations use this clock. Recorded geometry uses solver seconds.
const LONG_MS = 80;
const MAX_EVENTS = 48;
const EPS = 1e-7;
const ms = value => Math.round(value * 10) / 10;

export function createLivePlaybackTiming() {
  let lastWall = null, lastT = null, lastBuffer = 0, moving = false;
  let activeMs = 0, segmentStartMs = 0, breakAt = -Infinity, lastPresentedT = null;
  let hold = null, longestStep = null, stepCount = 0;
  const counts = {frameGap:0, poseHold:0, slowStep:0};
  const events = [];

  function record(event) {
    counts[event.kind]++;
    if (events.length < MAX_EVENTS) { events.push(event); return; }
    let shortest = 0;
    for (let i = 1; i < events.length; i++) {
      if (events[i].ms < events[shortest].ms) shortest = i;
    }
    if (event.ms > events[shortest].ms) events[shortest] = event;
  }
  function endHold() {
    if (hold && activeMs - hold.atActiveMs >= LONG_MS) {
      record({...hold, atActiveMs:ms(hold.atActiveMs), ms:ms(activeMs-hold.atActiveMs)});
    }
    hold = null;
  }
  return {
    frame(now, t, buffer) {
      if (!Number.isFinite(now) || !Number.isFinite(t) || (lastWall !== null && now <= lastWall)) return;
      if (lastWall !== null && moving) {
        const dt = now - lastWall;
        if (dt >= LONG_MS) {
          // No intervening screen samples: this interval cannot establish a pose hold.
          endHold();
          record({kind:'frameGap', atActiveMs:ms(activeMs), ms:ms(dt),
            fromT:lastT, toT:t, bufferedS:lastBuffer});
        } else if (Math.abs(t - lastT) <= EPS) {
          if (!hold) hold = {kind:'poseHold', atActiveMs:activeMs, fromT:lastT, toT:t, bufferedS:lastBuffer};
        } else {
          endHold();
        }
        activeMs += dt;
      } else if (lastT !== null && t > lastT + EPS) {
        moving = true;
        segmentStartMs = activeMs;
      }
      lastPresentedT = lastT = t;
      lastWall = now;
      lastBuffer = buffer;
    },
    pause(now = performance.now()) {
      endHold();
      moving = false;
      lastWall = lastT = null;
      breakAt = now;
    },
    step(sent, received, t, server) {
      if (sent < breakAt || !Number.isFinite(received - sent) || received < sent) return;
      stepCount++;
      const duration = received - sent;
      const atActiveMs = moving ? ms(Math.max(segmentStartMs, activeMs + sent - lastWall)) : null;
      const data = {atActiveMs, ms:ms(duration), toT:t};
      if (server) {
        for (const key of ['step_ms','controller_ms','controller_max_ms','controller_calls']) {
          if (Number.isFinite(server[key])) data[key] = server[key];
        }
      }
      if (!longestStep || data.ms > longestStep.ms) longestStep = data;
      if (duration >= LONG_MS) record({kind:'slowStep', ...data});
    },
    finish() {
      endHold();
      return {version:1, thresholdMs:LONG_MS, activeWallMs:ms(activeMs), lastPresentedT,
        stepCount, longestStep, counts:{...counts}, events:[...events].sort((a,b)=>(a.atActiveMs??0)-(b.atActiveMs??0))};
    },
  };
}
