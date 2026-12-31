/** Drum classification (ride, hand percussion) and fast chord streams. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chugChordStreams } from './charter/drumHands';
import { readDrumKit } from './charter/drumKit';
import type { SourceEvent } from './charter/common';

const RIDE = 51;
const CRASH = 49;
const KICK = 36;
/** 120 BPM: half a second a beat, two seconds a bar. */
const PERIOD = 0.5;
const BARS = [0, 2, 4, 6];

/** Eighth notes on the ride; the strokes in `unsure` were written as one-model crashes. */
function rideBar(unsure: number[]): SourceEvent[] {
  return Array.from({ length: 16 }, (_, i) =>
    unsure.includes(i)
      ? { onset: i * 0.25, class: CRASH, agree: 1, velocity: 90 }
      : { onset: i * 0.25, class: RIDE, agree: 2, velocity: 90 },
  );
}
const classes = (events: readonly SourceEvent[]) => events.map((e) => e.class);

test('an unconfirmed crash inside a ride pattern is the ride', () => {
  const read = readDrumKit(rideBar([1, 4, 6, 11]), BARS, PERIOD);
  assert.deepEqual(classes(read), Array(16).fill(RIDE));
});

test('a crash on the bar line, or one both models heard, stays a crash', () => {
  const events = rideBar([0, 8]);
  events[5] = { onset: 1.25, class: CRASH, agree: 2, velocity: 120 };
  const read = readDrumKit(events, BARS, PERIOD);
  assert.deepEqual([read[0].class, read[5].class, read[8].class], [CRASH, CRASH, CRASH]);
});

test('crashes with no ride around them, or with no second model, are left alone', () => {
  const crashes = Array.from({ length: 16 }, (_, i) => ({ onset: i * 0.25, class: CRASH, agree: 1 }));
  assert.equal(readDrumKit(crashes, BARS, PERIOD), crashes);
  // One model only: `agree: 1` then means "not checked".
  const single = rideBar([1, 4]).map((e) => ({ ...e, agree: 1 }));
  assert.equal(readDrumKit(single, BARS, PERIOD), single);
  // Ride strokes far from the crash say nothing about it.
  const far = [...rideBar([]), { onset: 20.25, class: CRASH, agree: 1 }];
  assert.equal(readDrumKit(far, BARS, PERIOD), far);
});

test('hand percussion gets pads only when there is no kit', () => {
  const percussion = Array.from({ length: 32 }, (_, i) => ({
    onset: i * 0.25,
    class: i % 4 === 0 ? 63 : i % 2 ? 70 : 56,
  }));
  const read = readDrumKit(percussion, BARS, PERIOD);
  assert.deepEqual([read[0].class, read[1].class, read[2].class], [47, 42, 42]);
  const withKit = [...percussion, ...Array.from({ length: 8 }, (_, i) => ({ onset: i, class: KICK }))];
  assert.equal(readDrumKit(withKit, BARS, PERIOD), withKit);
  // A handful of shaker hits is not a part.
  const few = percussion.slice(0, 8);
  assert.equal(readDrumKit(few, BARS, PERIOD), few);
});

test('a fast chord stream keeps both thumbs on the beat only', () => {
  const stream = (gap: number) =>
    Array.from({ length: 8 }, (_, i) => ({ t: i * gap, lanes: [0, 4], beat: i % 2 === 0, chugLane: 4 }));
  assert.deepEqual(
    chugChordStreams(stream(0.215)).map((s) => s.lanes.length),
    [2, 1, 2, 1, 2, 1, 2, 1],
  );
  // 8ths at 120 BPM are not "faster than 120", jitter and all.
  assert.ok(chugChordStreams(stream(0.2496)).every((s) => s.lanes.length === 2));
  // A lone off-beat stab is still a two-thumb accent.
  assert.deepEqual(chugChordStreams([{ t: 1, lanes: [0, 4], beat: false, chugLane: 4 }])[0].lanes, [0, 4]);
});
