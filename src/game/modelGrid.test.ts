/** The beat model's tempo map on its way into the chart grid. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { toBars } from './charter/common';
import { drumBarStarts } from './charter/drumBars';
import { FPS, SR, trackBeats } from './charter/dsp';
import { barsFromDownbeats, cleanBeats, patternBars } from './charter/modelGrid';

const grid = (from: number, count: number, step: number) => Array.from({ length: count }, (_, i) => from + i * step);
const onBeat = (beats: number[], step: number, from: number, to: number) =>
  beats.filter((b) => b >= from && b <= to).every((b) => Math.abs((b - 0.5) / step - Math.round((b - 0.5) / step)) * step < 0.03);

test('missed, doubled and 20 ms quantised beats become one steady pulse', () => {
  const step = 0.6;
  const raw = grid(0.5, 100, step)
    .filter((_, i) => i !== 20 && i !== 21 && i !== 60)
    .map((t) => Math.round(t * 50) / 50);
  // A double-time stretch.
  for (let i = 40; i < 50; i++) raw.push(Math.round((0.5 + (i + 0.5) * step) * 50) / 50);
  const clean = cleanBeats(raw, [], 60)!;
  assert.ok(Math.abs(clean.period - step) < 0.005);
  assert.ok(onBeat(clean.beats, step, 0.4, 59.9));
  const gaps = clean.beats.slice(1).map((t, i) => t - clean.beats[i]);
  assert.ok(gaps.every((g) => Math.abs(g - step) < 0.03), 'no holes and no extra beats');
});

test('very fast and very slow pulses are folded into the playable range', () => {
  const fast = cleanBeats(grid(0.5, 120, 60 / 200), grid(0.5 + 60 / 200, 30, (4 * 60) / 200), 36)!;
  assert.ok(Math.abs(fast.period - 0.6) < 0.005);
  // The kept half is the one that holds the downbeats.
  assert.ok(fast.beats.some((b) => Math.abs(b - 0.8) < 0.02));
  const slow = cleanBeats(grid(0.5, 40, 1.2), [], 48)!;
  assert.ok(Math.abs(slow.period - 0.6) < 0.005);
});

test('a tempo map that is mostly guesswork is refused', () => {
  assert.equal(cleanBeats(grid(0.5, 10, 0.5), [], 60), null, 'too few beats');
  assert.equal(cleanBeats(grid(0.5, 40, 0.5), [], 120), null, 'covers too little of the song');
  const holes = [...grid(0.5, 20, 0.5), ...grid(50.13, 20, 0.5)];
  assert.equal(cleanBeats(holes, [], 60), null, 'mostly filled in');
});

test('bar lines come back into step after an odd bar', () => {
  const lines = grid(0, 200, 0.125);
  const downbeats = [0, 2, 4, 5, 7, 9, 11, 13, 15];
  assert.deepEqual(drumBarStarts(lines, downbeats, 0.5, 0).slice(0, 9), [0, 16, 32, 40, 56, 72, 88, 104, 120]);
  // One stray downbeat in the middle of a bar is still ignored.
  assert.deepEqual(drumBarStarts(lines, [0, 2, 4, 5, 6, 8, 10], 0.5, 0).slice(0, 6), [0, 16, 32, 48, 64, 80]);
});

test('repeats are compared over the bar the song is really in', () => {
  const beats = grid(0, 48, 0.5);
  const waltz = barsFromDownbeats(beats, 0.5, grid(0, 16, 1.5))!;
  assert.equal(waltz.size, 3);
  const three = patternBars(waltz, 48 * 4);
  assert.equal(three.length, 12);
  assert.ok(toBars(grid(0, 192, 1), 0, three).every((bar) => bar.length === 12 && bar[0] % 12 === 0));
  assert.equal(patternBars(barsFromDownbeats(beats, 0.5, grid(0, 24, 1))!, 192).length, 16);
  assert.equal(barsFromDownbeats(beats, 0.5, [0, 1.5, 3.5, 6, 9.5, 10.5]), null);
});

/* A skank: every guitar chop is off the beat, so the audio alone hears the beat there. */
const BEAT = 60 / 90;
const DURATION = 24;
function skank(): Float32Array {
  const pcm = new Float32Array(DURATION * SR);
  for (let t = BEAT / 2; t < DURATION - 0.3; t += BEAT) {
    const at = Math.round(t * SR);
    for (let i = 0; i < 0.2 * SR; i++) {
      pcm[at + i] += 0.4 * Math.exp(-i / (0.05 * SR)) * Math.sin((2 * Math.PI * 220 * i) / SR);
    }
  }
  return pcm;
}
const chart = (beats: number[] | undefined, laneCount: 4 | 5 = 4) =>
  chartSongFromAudio({
    pcm: { guitar: skank() }, events: {}, bpm: 90, beats,
    downbeats: grid(0, 9, 4 * BEAT), duration: DURATION, laneCount,
  });

test("the model's beats put the grid on the real beat, at both lane counts", () => {
  for (const lanes of [4, 5] as const) {
    const out = chart(grid(0, 36, BEAT), lanes);
    assert.equal(out.grid, 'model');
    assert.ok(out.beats.every((b) => Math.abs(b / BEAT - Math.round(b / BEAT)) * BEAT < 0.04));
    assert.ok(out.downbeats.every((d) => Math.abs(d / (4 * BEAT) - Math.round(d / (4 * BEAT))) < 0.02));
    assert.ok(out.stems.guitar!.length > 20);
  }
});

test('a model tempo that does not fit the audio is ignored', () => {
  assert.equal(chart(grid(0, 46, BEAT * 0.77)).grid, 'audio');
  assert.equal(chart(undefined).grid, 'audio');
});

test('when the model failed, the tracker is not tied to the default 120 BPM', () => {
  const flux = new Float32Array(Math.round(30 * FPS));
  for (let t = 0.2; t < 30; t += 60 / 92) flux[Math.round(t * FPS)] = 8;
  assert.ok(Math.abs(60 / trackBeats(flux, 120, true).period - 92) < 1);
  assert.ok(60 / trackBeats(flux, 120).period >= 101, 'a real hint still limits the search');
});

test('a stretch the model hears off the beat does not move the pulse', () => {
  const raw = grid(0.5, 100, 0.5).map((t, i) => (i >= 40 && i < 52 ? t + 0.25 : t));
  const clean = cleanBeats(raw, [], 50)!;
  assert.ok(onBeat(clean.beats, 0.5, 0.4, 49.9));
});
