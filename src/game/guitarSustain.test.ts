/** A held note stays held, and a riff is charted the same way each time it comes round. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';

const BPM = 110;
const SIXTEENTH = 15 / BPM;

/** [16th in the bar, pitch, length in 16ths] */
type Bar = ReadonlyArray<readonly [number, number, number]>;
interface Note {
  t: number;
  len: number;
  pitch: number;
}

const song = (bars: readonly Bar[]): Note[] =>
  bars.flatMap((bar, b) =>
    bar.map(([at, pitch, len]) => ({ t: 1 + (b * 16 + at) * SIXTEENTH, len: len * SIXTEENTH, pitch })),
  );

/** Picked strings: a few harmonics, a click on the attack, a slow decay and optional vibrato in level. */
function render(notes: readonly Note[], bars: number, waver = 0): Float32Array {
  const pcm = new Float32Array(Math.round((2 + bars * 16 * SIXTEENTH) * SR));
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const { t, len, pitch } of notes) {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(t * SR);
    const n = Math.round(len * 0.97 * SR);
    for (let i = 0; i < n && start + i < pcm.length; i++) {
      const s = i / SR;
      const edge = Math.min(1, i / (0.003 * SR), (n - i) / (0.01 * SR));
      let v = 0;
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * hz * h * s) / h;
      const click = i < 200 ? noise() * 0.8 : 0;
      const level = 1 + (s > 0.15 ? waver * Math.sin(2 * Math.PI * 5.5 * s) : 0);
      pcm[start + i] += 0.18 * edge * level * Math.exp(-s / 2.5) * (v + click);
    }
  }
  return pcm;
}

const written = (notes: readonly Note[]): SourceEvent[] =>
  notes.map((n) => ({ onset: n.t, offset: n.t + n.len * 0.95, pitch: n.pitch, velocity: 80 }));

/** What each bar shows: 16th, lanes and whether it is held. */
function chart(bars: number, pcm: Float32Array, events: SourceEvent[]) {
  const beat = 4 * SIXTEENTH;
  const notes = chartSongFromAudio({
    pcm: { guitar: pcm },
    events: { guitar: events },
    bpm: BPM,
    beats: Array.from({ length: bars * 4 + 1 }, (_, i) => 1 + i * beat),
    downbeats: Array.from({ length: bars }, (_, i) => 1 + i * 4 * beat),
    duration: 2 + bars * 16 * SIXTEENTH,
  }).stems.guitar!;
  return Array.from({ length: bars }, (_, b) => {
    const mine = new Map<number, { lanes: number[]; held: number }>();
    for (const n of notes) {
      const line = Math.round((n.spotTime - 1) / SIXTEENTH) - b * 16;
      if (line < 0 || line >= 16) continue;
      const at = mine.get(line) ?? { lanes: [], held: 0 };
      at.lanes.push(n.lane);
      at.held = Math.max(at.held, n.length / SIXTEENTH);
      mine.set(line, at);
    }
    return [...mine].sort((a, b) => a[0] - b[0]).map(([line, n]) => ({ line, lanes: n.lanes.sort().join(''), held: n.held }));
  });
}
const lines = (bar: ReturnType<typeof chart>[number]) => bar.map((n) => n.line);

const HELD: Bar = [[0, 52, 12], [12, 55, 2], [14, 57, 2]];
const held = song(Array<Bar>(8).fill(HELD));

function assertHeld(events: SourceEvent[], pcm = render(held, 8)) {
  for (const bar of chart(8, pcm, events)) {
    assert.deepEqual(lines(bar), [0, 12, 14]);
    assert.ok(bar[0].held > 9, `held ${bar[0].held} of 12`);
  }
}

/** The long note, transcribed as two pieces with `second` deciding the later one. */
const inTwoPieces = (second: (e: SourceEvent) => SourceEvent) =>
  written(held).flatMap((e) =>
    e.pitch === 52
      ? [{ ...e, offset: e.onset + 5 * SIXTEENTH }, second({ ...e, onset: e.onset + 6 * SIXTEENTH })]
      : [e],
  );

test('a held note written in two pieces stays one hold', () => {
  assertHeld(inTwoPieces((e) => e));
  assertHeld(inTwoPieces((e) => e), render(held, 8, 0.25));
});

test('a harmonic written after the held note was let go does not cut it', () => {
  assertHeld(inTwoPieces((e) => ({ ...e, pitch: 59 })));
});

test('a repeat that holds its last note gains no notes inside the hold', () => {
  const busy: Bar = [[0, 40, 2], [2, 43, 2], [4, 45, 2], [6, 47, 2], [8, 45, 2], [10, 43, 2]];
  const ending: Bar = [[0, 40, 2], [2, 43, 2], [4, 45, 2], [6, 47, 10]];
  const bars = [busy, busy, busy, ending, busy, busy, busy, ending];
  const notes = song(bars);
  const out = chart(8, render(notes, 8), written(notes));
  for (const b of [3, 7]) {
    assert.deepEqual(lines(out[b]), [0, 2, 4, 6]);
    assert.ok(out[b][3].held > 7);
  }
  assert.deepEqual(lines(out[0]), [0, 2, 4, 6, 8, 10]);
});

const RIFF: Bar = [[0, 40, 2], [2, 40, 1], [3, 40, 1], [4, 43, 2], [6, 43, 2], [8, 45, 2], [10, 45, 2], [12, 47, 4]];

test('one misread pitch in a copy of a riff does not change that bar', () => {
  const notes = song(Array<Bar>(8).fill(RIFF));
  // A different slip in most copies: a semitone, a tone, an octave.
  const slips: Array<[number, number, number]> = [[1, 3, 1], [2, 0, -1], [4, 5, 2], [5, 6, 12], [6, 2, 1]];
  const events = written(notes);
  for (const [bar, note, by] of slips) events[bar * RIFF.length + note].pitch! += by;
  const out = chart(8, render(notes, 8), events);
  for (const bar of out) assert.deepEqual(bar.map((n) => `${n.line}:${n.lanes}`), out[0].map((n) => `${n.line}:${n.lanes}`));
});

test('a variation that really sounds different keeps its own notes', () => {
  const turn: Bar = RIFF.map(([at, pitch, len]) => [at, at === 12 ? 38 : pitch, len] as const);
  const notes = song([RIFF, RIFF, RIFF, turn, RIFF, RIFF, RIFF, turn]);
  const out = chart(8, render(notes, 8), written(notes));
  const last = (b: number) => out[b][out[b].length - 1].lanes;
  assert.equal(last(3), last(7));
  assert.notEqual(last(3), last(0));
});

test('a note picked again over a ringing one is still a new note', () => {
  const bar: Bar = [[0, 45, 12], [6, 52, 6], [12, 47, 4]];
  const notes = song(Array<Bar>(8).fill(bar));
  for (const b of chart(8, render(notes, 8), written(notes))) assert.deepEqual(lines(b), [0, 6, 12]);
});
