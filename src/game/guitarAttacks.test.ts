/** One pick attack, one note: transcription noise on a ringing guitar (`charter/guitarAttacks.ts`). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';

const BPM = 100;
const BEAT = 60 / BPM;
const BARS = 8;
const DURATION = 2 + BARS * 4 * BEAT;

interface Pick {
  t: number;
  len: number;
  pitch: number;
  /** Slurred: fades in, so there is no pick attack. */
  soft?: boolean;
}

/** `at` and `len` in beats, repeated every bar. */
const bars = (bar: Array<[number, number, number, boolean?]>): Pick[] =>
  Array.from({ length: BARS }, (_, b) =>
    bar.map(([at, pitch, len, soft]) => ({ t: 1 + (b * 4 + at) * BEAT, len: len * BEAT, pitch, soft })),
  ).flat();

function render(picks: readonly Pick[]): Float32Array {
  const pcm = new Float32Array(Math.round(DURATION * SR));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const { t, len, pitch, soft } of picks) {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(t * SR);
    const n = Math.round(len * SR);
    for (let i = 0; i < n && start + i < pcm.length; i++) {
      const edge = Math.min(1, i / ((soft ? 0.03 : 0.003) * SR), (n - i) / (0.01 * SR));
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin((2 * Math.PI * hz * h * i) / SR) / h;
      const click = !soft && i < 200 ? noise() * 0.8 : 0;
      pcm[start + i] += 0.18 * edge * Math.exp(-i / SR / 2.5) * (v + click);
    }
  }
  return pcm;
}

const written = (picks: readonly Pick[]): SourceEvent[] =>
  picks.map((p) => ({ onset: p.t, offset: p.t + p.len, pitch: p.pitch, velocity: 80 }));

function chart(picks: readonly Pick[], events: SourceEvent[]) {
  const notes = chartSongFromAudio({
    pcm: { guitar: render(picks) },
    events: { guitar: events },
    bpm: BPM,
    beats: Array.from({ length: BARS * 4 + 1 }, (_, i) => 1 + i * BEAT),
    downbeats: Array.from({ length: BARS }, (_, i) => 1 + i * 4 * BEAT),
    duration: DURATION,
  }).stems.guitar!;
  const times = [...new Set(notes.map((n) => n.spotTime))].sort((a, b) => a - b);
  return times.map((t) => notes.filter((n) => n.spotTime === t));
}

/** Two long notes a bar: what a player hears is two holds. */
const ringing = bars([[0, 45, 1.9], [2, 48, 1.9]]);

function assertTwoHoldsABar(events: SourceEvent[]) {
  const out = chart(ringing, events);
  assert.equal(out.length, ringing.length, `strikes at ${out.map((o) => o[0].spotTime.toFixed(2))}`);
  for (const o of out) {
    assert.equal(o.length, 1, `two lanes at ${o[0].spotTime}`);
    assert.equal(o[0].type, 'hold', `tap at ${o[0].spotTime}`);
  }
}

test('a ringing note written down in pieces is one hold', () => {
  const pieces = written(ringing).flatMap((e) => {
    const step = (e.offset! - e.onset) / 4;
    return [0, 1, 2, 3].map((i) => ({ ...e, onset: e.onset + i * step, offset: e.onset + (i + 1) * step }));
  });
  assertTwoHoldsABar(pieces);
});

test('harmonics and strings nobody picked over a ringing note add nothing', () => {
  const ghosts = written(ringing).flatMap((e) =>
    [[0.45, 7], [0.8, 19], [1.05, 16]].map(([after, up]) => ({
      onset: e.onset + after, offset: e.onset + after + 0.2, pitch: e.pitch! + up, velocity: 60,
    })),
  );
  assertTwoHoldsABar([...written(ringing), ...ghosts]);
});

test('a string written late after its own attack is not a second note', () => {
  const late = written(ringing).map((e) => ({ ...e, onset: e.onset + 0.11, pitch: e.pitch! + 7 }));
  const out = chart(ringing, [...written(ringing), ...late]);
  assert.equal(out.length, ringing.length, `strikes at ${out.map((o) => o[0].spotTime.toFixed(2))}`);
});

test('one strum written over two onsets is one stroke', () => {
  const strum = bars([[0, 40, 1.5], [2, 43, 1.5]]);
  const spread = [...strum, ...strum.map((p) => ({ ...p, t: p.t + 0.06, len: p.len - 0.06, pitch: p.pitch + 7 }))];
  const out = chart(spread, written(spread));
  assert.equal(out.length, strum.length);
  for (const o of out) assert.equal(o.length, 2);
});

test('separately picked 8ths stay separate notes', () => {
  const picks = bars([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((at, i) => [at, 45 + (i % 3) * 2, 0.45]));
  assert.equal(chart(picks, written(picks)).length, picks.length);
});

test('a hammer-on with no attack is still a note', () => {
  const picks = bars([[0, 45, 0.5], [0.5, 48, 1, true], [2, 45, 1]]);
  assert.equal(chart(picks, written(picks)).length, picks.length);
});
