import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartSongFromAudio } from '.';
import { writtenNote } from './bassSustains';
import { SR } from './dsp';
import { RELEASE_SEC } from './guitar';

interface Pluck {
  /** Beats from the first bar line. */
  b: number;
  len: number;
  pitch: number;
  velocity?: number;
}

/** A plucked bass line that fades as a real string does, charted at `bpm`. */
function chart(bpm: number, bar: Pluck[], { tau = 1.2, transcribed = true, lanes = 5 as 4 | 5 } = {}) {
  const beat = 60 / bpm;
  const bars = 8;
  const duration = 4 + bars * 4 * beat;
  const plucks = Array.from({ length: bars }, (_, i) => bar.map((p) => ({ ...p, b: p.b + i * 4 }))).flat();
  const pcm = new Float32Array(Math.ceil(duration * SR));
  for (const p of plucks) {
    const hz = 440 * 2 ** ((p.pitch - 69) / 12);
    const start = Math.round((2 + p.b * beat) * SR);
    const n = Math.round(p.len * beat * SR);
    for (let i = 0; i < n && start + i < pcm.length; i++) {
      const x = (2 * Math.PI * hz * i) / SR;
      const edge = Math.min(1, i / (0.004 * SR), (n - i) / (0.02 * SR));
      pcm[start + i] += 0.3 * edge * Math.exp(-i / SR / tau) * (Math.sin(x) + 0.5 * Math.sin(2 * x));
    }
  }
  const events = plucks.map((p) => ({
    onset: 2 + p.b * beat, offset: 2 + (p.b + p.len) * beat, pitch: p.pitch, velocity: p.velocity ?? 80,
  }));
  const notes = chartSongFromAudio({
    pcm: { bass: pcm },
    events: { bass: transcribed ? events : [] },
    bpm,
    beats: Array.from({ length: Math.floor(duration / beat) }, (_, i) => (2 % beat) + i * beat),
    downbeats: Array.from({ length: bars + 1 }, (_, i) => 2 + i * 4 * beat),
    duration,
    laneCount: lanes,
  }).stems.bass!;
  return { notes, beat };
}

const whole: Pluck[] = [{ b: 0, len: 4, pitch: 33 }];

test('a fading whole note is held to its end, at any tempo', () => {
  for (const bpm of [80, 120, 170]) {
    for (const lanes of [4, 5] as const) {
      const { notes, beat } = chart(bpm, whole, { lanes });
      assert.equal(notes.length, 8);
      for (const n of notes) assert.ok(n.length >= 3.4 * beat && n.length < 4 * beat, `${bpm}: ${n.length / beat}`);
    }
  }
});

test('without a transcription a ringing note is still held', () => {
  const { notes, beat } = chart(100, whole, { transcribed: false });
  assert.equal(notes.length, 8);
  for (const n of notes) assert.ok(n.length >= 2 * beat, `${n.length / beat}`);
});

test('a muted pluck with a rest after it stays a tap', () => {
  const { notes } = chart(100, [{ b: 0, len: 0.25, pitch: 33 }], { tau: 4 });
  assert.equal(notes.length, 8);
  for (const n of notes) assert.equal(n.type, 'tap');
});

test('every sustain leaves time to let go, and repeated bars hold alike', () => {
  const bar = [{ b: 0, len: 2, pitch: 33 }, { b: 2, len: 2, pitch: 40 }];
  for (const bpm of [90, 140]) {
    const { notes } = chart(bpm, bar);
    assert.equal(notes.length, 16);
    notes.forEach((n, i) => {
      assert.equal(n.type, 'hold');
      const next = notes[i + 1];
      if (next) assert.ok(next.spotTime - n.spotTime - n.length >= RELEASE_SEC - 0.005);
    });
    const lengths = notes.slice(2, 14).map((n) => Math.round(n.length * 10));
    assert.equal(new Set(lengths).size, 1, `${lengths}`);
  }
});

test('the hold ends where the next written note starts, charted or not', () => {
  const events = [
    { onset: 1, offset: 4, pitch: 33 },
    { onset: 2.5, offset: 2.7, pitch: 45 },
  ];
  assert.equal(writtenNote(events, 1, 8, () => true).cut, 1.5);
  // Overlapping and inaudible: a misreading, not a new pluck.
  assert.equal(writtenNote(events, 1, 8, () => false).cut, Infinity);
});

test('a long note reported in pieces is one note until it is plucked again', () => {
  const events = [
    { onset: 1, offset: 2, pitch: 33 },
    { onset: 2.01, offset: 3, pitch: 33 },
  ];
  assert.deepEqual(writtenNote(events, 1, 8, () => false), { length: 2, cut: Infinity });
  assert.ok(Math.abs(writtenNote(events, 1, 8, () => true).cut - 1.01) < 1e-9);
});
