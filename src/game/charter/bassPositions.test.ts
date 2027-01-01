/** Bass lanes planned over the whole song, and every played note on the highway. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BASS_CHART_LIMITS, limitSpeed, stepAside, BASS_LIMITS } from './bass';
import { bassPositions, type PositionNote } from './bassPositions';
import { bassSustains } from './bassSustains';
import { BASS_EVERY_NOTE_REVISION } from './charterVersion';
import { laneView } from '../laneLayout';
import type { Slot } from './pitched';
import type { ChartNote, HighwaySong } from '../types';

/** One pitch per `every` lines, `bpm` 120. */
const line = (pitches: number[], every = 4): PositionNote[] =>
  pitches.map((root, k) => ({ i: k * every, t: (k * every) / 8, root }));

/** The lane of a pitch by its height among the pitches of the part. */
const homeOf = (notes: PositionNote[]) => {
  const sorted = notes.map((n) => n.root).sort((a, b) => a - b);
  return (p: number) => Math.min(3, Math.floor((sorted.indexOf(p) / sorted.length) * 4));
};
const plan = (notes: PositionNote[], lanes = 4) => bassPositions(notes, lanes, homeOf(notes), 0);
const bars = (out: number[], per = 4) =>
  Array.from({ length: out.length / per }, (_, b) => out.slice(b * per, b * per + per).join(''));

test('a walking line keeps its direction inside bars and over bar lines', () => {
  const walk = [38, 41, 45, 44, 43, 47, 41, 37, 36, 40, 43, 45, 48, 47, 45, 43];
  assert.deepEqual(bars(plan(line([...walk, ...walk]))), ['0132', '2310', '0123', '3210', '0132', '2310', '0123', '3210']);
});

test('a long descending line wraps to the top instead of sitting on one lane', () => {
  const steps = [48, 48, 47, 47, 45, 45, 43, 43, 41, 41, 40, 40, 38, 38, 36, 36];
  assert.deepEqual(bars(plan(line(steps))), ['3322', '1100', '3322', '1100']);
});

test('the root stays on its lane while the notes around it change', () => {
  const riff = [28, 28, 28, 26, 27, /* */ 28, 28, 28, 31, 32];
  const at = [0, 4, 8, 12, 14];
  const notes = Array.from({ length: 8 }, (_, bar) =>
    at.map((a, k) => ({ i: bar * 16 + a, t: (bar * 16 + a) / 8, root: riff[(bar % 2) * 5 + k] }))
  ).flat();
  const out = plan(notes);
  assert.equal(new Set(out.filter((_, k) => notes[k].root === 28)).size, 1);
});

test('a riff moved to another root keeps its shape, and repeats are identical', () => {
  const riff = (r: number) => [r, r + 3, r + 5, r + 3];
  const roots = [28, 28, 33, 33, 35, 35, 28, 28];
  const out = bars(plan(line(roots.flatMap(riff))));
  assert.equal(out[0], out[1]);
  assert.equal(out[0], out[6]);
  const shape = (s: string) => [...s].map((c) => Number(c) - Number(s[0])).join();
  assert.equal(shape(out[2]), shape(out[0]));
});

test('lanes stay on the highway for any input, on four and five lanes', () => {
  let seed = 5;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const lanes of [4, 5]) {
    let i = 0;
    const notes = Array.from({ length: 2000 }, () => {
      i += 1 + rand(5);
      return { i, t: i / 8, root: rand(10) ? 24 + rand(30) : -1 };
    });
    const out = plan(notes, lanes);
    assert.equal(out.length, notes.length);
    assert.ok(out.every((l) => Number.isInteger(l) && l >= 0 && l < lanes));
    assert.deepEqual(plan(notes, lanes), out, 'same song, same chart');
  }
  assert.deepEqual(bassPositions([], 4, () => 0, 0), []);
  assert.deepEqual(plan(line([-1, -1])).length, 2);
});

const slots = (bpm: number, on: (k: number) => boolean): Slot[] =>
  Array.from({ length: 128 }, (_, i) => ({
    i, t: 1 + (i * 15) / bpm, strength: 1, level: 1, on: on(i % 16), chord: false, root: 28, heard: true,
    backed: true, calm: true,
  }));

test('a gallop and a 16th run are charted whole, calm section or not', () => {
  for (const bpm of [90, 125, 150, 170]) {
    for (const on of [(k: number) => k % 4 !== 1, () => true]) {
      const list = slots(bpm, on);
      const before = list.filter((s) => s.on).length;
      limitSpeed(list, 0, undefined, BASS_CHART_LIMITS);
      assert.equal(list.filter((s) => s.on).length, before, `${bpm} BPM`);
    }
  }
});

test('the five-lane view does not break up a real bass repeat on charts that have them', () => {
  const bass: ChartNote[] = Array.from({ length: 8 }, (_, i) => ({
    id: `b${i}`, stem: 'bass', spotTime: 1 + i * 0.12, lane: 1, type: 'tap', length: 0,
  }));
  const song = {
    nativeLaneCount: 4, chartRevision: BASS_EVERY_NOTE_REVISION, downbeats: [1, 20],
    stems: { drums: [], bass, guitar: [], piano: [] },
  } as unknown as HighwaySong;
  assert.equal(new Set(laneView(song, 5).stems.bass.map((n) => n.lane)).size, 1);
  // A run made only by merging two lanes is still broken.
  const merged = stepAside([0, 0.12, 0.24].map((t) => ({ t })), [1, 1, 1], 4, () => true, BASS_LIMITS, () => false);
  assert.deepEqual(merged, [1, 1, 2]);
});

test('in a slow song a held quarter is sustained; a muted one and a faster one are taps', () => {
  const held = (bpm: number, written: number) => {
    const beat = 60 / bpm;
    const hits = Array.from({ length: 4 }, (_, k) => ({ i: k * 4, t: 1 + k * beat, root: 28 }) as Slot);
    const lines = Array.from({ length: 32 }, (_, i) => 1 + (i * beat) / 4);
    return bassSustains(hits, hits.map(() => [1]), {
      lines, phase: 0, holdGapBeats: 1.4, holdMinBeats: 1, ringFloor: 0.4, period: () => beat,
      ring: (_, gap) => Math.min(gap, written * beat), struck: () => true,
      events: hits.map((h) => ({ onset: h.t, offset: h.t + written * beat, pitch: 28 })),
    })[0].len;
  };
  assert.ok(held(75, 0.95) > 0.4);
  assert.equal(held(75, 0.4), 0);
  assert.equal(held(96, 0.95), 0);
  assert.equal(held(120, 0.95), 0);
});
