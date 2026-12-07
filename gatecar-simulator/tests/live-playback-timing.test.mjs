import assert from 'node:assert/strict';
import test from 'node:test';
import {createLivePlaybackTiming} from '../web/live-playback-timing.js';

test('visible holds and missing display frames have separate intervals; startup and pauses are excluded', () => {
  const log = createLivePlaybackTiming();
  log.frame(0, 0, 0);
  log.frame(850, 0, .05);
  log.frame(900, .01, .14);
  for (let now=910; now<=1000; now+=10) log.frame(now, .01, 0);
  log.frame(1120, .05, .1);
  log.pause(1150);
  log.frame(5000, .05, .2);
  log.frame(5010, .06, .19);
  log.frame(5020, .07, .18);
  const summary = log.finish();
  assert.equal(summary.activeWallMs, 230);
  assert.equal(summary.lastPresentedT, .07);
  assert.deepEqual(summary.counts, {frameGap:1, poseHold:1, slowStep:0});
  assert.deepEqual(summary.events.map(e=>[e.kind,e.ms,e.atActiveMs]),
    [['poseHold',100,0],['frameGap',120,100]]);
});

test('requests spanning a pause are excluded and the longest request carries actual server timings', () => {
  const log = createLivePlaybackTiming();
  log.step(10, 80, .06);
  log.pause(100);
  log.step(90, 5000, .12);
  log.step(5030, 5240, .18, {step_ms:9.4,controller_ms:2.7,controller_max_ms:.4,controller_calls:12});
  const s = log.finish();
  assert.equal(s.stepCount, 2);
  assert.equal(s.longestStep.ms, 210);
  assert.equal(s.longestStep.controller_calls, 12);
  assert.equal(s.longestStep.step_ms, 9.4);
  assert.equal(s.counts.slowStep, 1);
  assert.equal(s.events[0].toT, .18);
});

test('long runs keep a bounded event list including the worst delays', () => {
  const log = createLivePlaybackTiming();
  for (let n=0; n<200; n++) log.step(n*1000, n*1000+100+n, n*.06);
  const s = log.finish();
  assert.equal(s.stepCount, 200);
  assert.equal(s.counts.slowStep, 200);
  assert.equal(s.events.length, 48);
  assert.equal(s.longestStep.ms, 299);
  assert.ok(s.events.some(e=>e.ms===299));
  assert.equal(s.activeWallMs, 0);
});
