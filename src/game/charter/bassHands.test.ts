/** The bass hand rules: real octaves, two thumbs, no hidden jacks. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bassLanes, cleanBassEvents, stepAside } from './bass';
import { BASS_HANDS_REVISION, CHART_REVISION } from './charterVersion';
import { FPS, SR } from './dsp';
import { PROFILES, finishPitched, type Slot } from './pitched';

const slot = (i: number, root: number, step = 0.125): Slot => ({
  i, t: 1 + i * step, strength: 1, level: 1, on: true, chord: false, root, heard: true, backed: true,
});

test('when both models heard a note, it beats a louder one only one of them heard', () => {
  const both = [
    { onset: 1, pitch: 40, velocity: 90, agree: 1 },
    { onset: 1.01, pitch: 28, velocity: 70, agree: 2 },
  ];
  assert.deepEqual(cleanBassEvents(both, true).map((e) => e.pitch), [28]);
  // Older charts, and their harder tiers, still take the loudest.
  assert.deepEqual(cleanBassEvents(both).map((e) => e.pitch), [40]);
});

/** Eight bars of quarters; the fourth opens an octave up. Returns that bar's lanes. */
function octaveBar(agree: boolean): number[] {
  const riff = [28, 31, 33, 35];
  const up = [40, 31, 33, 35];
  const slots: Slot[] = Array.from({ length: 128 }, (_, i) => {
    const bar = Math.floor(i / 16);
    const on = i % 4 === 0;
    return {
      ...slot(i, on ? (bar % 4 === 3 ? up : riff)[(i % 16) / 4] : -1), on, heard: on, backed: on,
      confirmed: on && agree,
    };
  });
  const seconds = 20;
  const f = { rms: new Float32Array(seconds * FPS) } as never;
  const grid = { beats: Array.from({ length: 32 }, (_, i) => 1 + i * 0.5), lines: slots.map((s) => s.t), period: 0.5 };
  const strikes = finishPitched(slots, f, new Float32Array(seconds * SR), [], grid, PROFILES.bass, 0, 4);
  return strikes.slice(12, 16).map((s) => s.lanes[0]);
}

test('a real octave up keeps its place at the top; a doubtful one is still corrected', () => {
  const [first, ...rest] = octaveBar(true);
  assert.ok(rest.every((l) => l < first), `${[first, ...rest]}`);
  const [slip, next] = octaveBar(false);
  assert.ok(slip < next, 'an unconfirmed octave reads as the usual low note');
});

test('two notes traded quickly are split between the thumbs', () => {
  const hits = Array.from({ length: 32 }, (_, i) => slot(i, i % 2 ? 35 : 28));
  const low = () => 0;
  const [a, b] = bassLanes(hits, 4, 0, low, undefined, undefined, true).map(([l]) => l);
  assert.ok(a < b && a < 2 && b >= 2, `${a}, ${b}`);
  // Without the rule (guitar and piano) the layout is as before.
  assert.deepEqual(bassLanes(hits, 4, 0, low).slice(0, 2), [[0], [1]]);
});

test('a slow line is not moved for the thumbs', () => {
  const hits = Array.from({ length: 8 }, (_, i) => slot(i * 4, i % 2 ? 35 : 28, 0.15));
  assert.deepEqual(bassLanes(hits, 4, 0, () => 0, undefined, undefined, true).slice(0, 2), [[0], [1]]);
});

test('a third fast strike on one lane steps aside, the way the pitch went', () => {
  const hits = [0, 0.12, 0.24, 0.36, 1].map((t) => ({ t }));
  assert.deepEqual(stepAside(hits, [1, 1, 1, 1, 1], 4, () => true), [1, 1, 2, 1, 1]);
  assert.deepEqual(stepAside(hits, [0, 0, 0, 0, 0], 4, () => false), [0, 0, 1, 0, 0]);
  // Slow notes may stay where they are.
  assert.deepEqual(stepAside([{ t: 0 }, { t: 0.5 }, { t: 1 }], [2, 2, 2], 4, () => true), [2, 2, 2]);
});

test('bass hand rules revision is active', () => {
  assert.ok(CHART_REVISION >= BASS_HANDS_REVISION);
});
