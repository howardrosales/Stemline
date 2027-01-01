import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VisualClock } from './paint/visualClock';
import type { RenderFrameSnapshot } from './protocol';
import type { SongRenderIndex } from './sceneBuilder';

const FRAME = 1 / 60;
const SONG = { duration: 300 } as SongRenderIndex;

const snap = (songTime: number, more: Partial<RenderFrameSnapshot> = {}): RenderFrameSnapshot => ({
  phase: 'playing',
  activeStem: 'drums',
  scrollSpeed: 1,
  songTime,
  ducked: false,
  pressedMask: 0,
  clockRate: 1,
  sampledAt: songTime * 1000,
  ...more,
});

/** Drives the clock the way the render worker does: readings arrive, frames draw. */
function rig() {
  const clock = new VisualClock();
  let last = snap(0, { phase: 'title' });
  let frame = 0;
  const drawn: number[] = [];
  return {
    drawn,
    send(next: RenderFrameSnapshot) {
      clock.follow(next, last);
      last = next;
    },
    /** One display frame; `reading` is false while the main thread is busy. */
    step(reading = true, rate = 1) {
      frame += 1;
      const now = frame * FRAME;
      if (reading) this.send(snap(now * rate, { clockRate: rate, sampledAt: now * 1000 }));
      clock.tick(FRAME, last);
      drawn.push(clock.displayTime(FRAME, last, SONG, now * 1000));
    },
  };
}

const steps = (drawn: number[]) => drawn.slice(1).map((t, i) => t - drawn[i]);

for (const rate of [1, 0.5]) {
  test(`a busy main thread never jerks the highway (speed ${rate})`, () => {
    const r = rig();
    // 150ms of silence every second and a half.
    for (let i = 1; i <= 600; i++) r.step(i % 90 < 81, rate);
    // The first frames ease in from the start.
    for (const d of steps(r.drawn).slice(20)) assert.ok(Math.abs(d - FRAME * rate) < 0.002, `step ${d}`);
  });
}

test('an old reading sent again by a tap does not pull the highway back', () => {
  const r = rig();
  for (let i = 1; i <= 30; i++) r.step();
  const old = snap(30 * FRAME, { sampledAt: 30 * FRAME * 1000 });
  for (let i = 0; i < 8; i++) {
    r.send(old);
    r.step(false);
  }
  for (const d of steps(r.drawn).slice(5)) assert.ok(Math.abs(d - FRAME) < 0.002, `step ${d}`);
});

test('a long stall stops the highway without ever reversing it', () => {
  const r = rig();
  for (let i = 1; i <= 30; i++) r.step();
  for (let i = 0; i < 60; i++) r.step(false);
  for (let i = 0; i < 30; i++) r.step();
  for (const d of steps(r.drawn)) assert.ok(d >= 0, `step ${d}`);
  assert.ok(Math.abs(r.drawn.at(-1)! - 120 * FRAME) < 0.002);
});

test('a clock held for a moment holds the highway where it is', () => {
  const r = rig();
  for (let i = 1; i <= 30; i++) r.step();
  const before = r.drawn.at(-1)!;
  r.send(snap(before - 0.02, { clockRate: 0 }));
  r.step(false);
  assert.equal(r.drawn.at(-1), before);
});

test('a real rewind, such as a drill loop, is followed at once', () => {
  const r = rig();
  for (let i = 1; i <= 120; i++) r.step();
  r.send(snap(0.5, { sampledAt: 121 * FRAME * 1000 }));
  r.step(false);
  assert.ok(Math.abs(r.drawn.at(-1)! - 0.5) < 0.02);
});

test('pausing shows exactly the paused position', () => {
  const r = rig();
  for (let i = 1; i <= 60; i++) r.step();
  r.send(snap(0.98, { phase: 'paused', clockRate: 0 }));
  r.step(false);
  assert.equal(r.drawn.at(-1), 0.98);
});
