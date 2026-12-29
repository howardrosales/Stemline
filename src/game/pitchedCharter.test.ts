/** Audio charter behaviour for bass, piano and other, on small synthesized stems. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { FPS, SR } from './charter/dsp';
import { PROFILES, Slot, detectSlots, finishPitched } from './charter/pitched';
import type { StemId } from './types';

const DURATION = 16;
const BEAT = 0.5;

interface Tone {
  t: number;
  len: number;
  pitch: number;
  amp?: number;
  /** Fade-in seconds: longer = softer attack. */
  attack?: number;
}

/** A plain tone with a few harmonics, a fade-in and a 150 ms release (no end click). */
function render(tones: Tone[]): Float32Array {
  const pcm = new Float32Array(DURATION * SR);
  for (const { t, len, pitch, amp = 0.3, attack = 0.008 } of tones) {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(t * SR);
    const n = Math.round(len * SR);
    for (let i = 0; i < n && start + i < pcm.length; i++) {
      const edge = Math.min(1, i / (attack * SR), (n - i) / (0.15 * SR));
      const x = (2 * Math.PI * hz * i) / SR;
      pcm[start + i] += amp * edge * (Math.sin(x) + 0.4 * Math.sin(2 * x) + 0.2 * Math.sin(3 * x));
    }
  }
  return pcm;
}

const written = (tones: Tone[]): SourceEvent[] =>
  tones.map(({ t, len, pitch }) => ({ onset: t, offset: t + len, pitch }));

function chart(stem: StemId, tones: Tone[], events: SourceEvent[] = written(tones)) {
  return chartSongFromAudio({
    pcm: { [stem]: render(tones) },
    events: { [stem]: events },
    bpm: 120,
    downbeats: Array.from({ length: DURATION / 2 }, (_, i) => i * 2),
    duration: DURATION,
    laneCount: 5,
  }).stems[stem]!;
}

const near = <T extends { spotTime: number }>(notes: T[], t: number) =>
  notes.filter((n) => Math.abs(n.spotTime - t) < 0.08);

test('a long bass note followed by a rest is held', () => {
  // Two-beat notes, then four beats of nothing.
  const tones = [0, 1, 2, 3, 4].map((k) => ({ t: 1 + k * 3, len: 1, pitch: 40 }));
  const notes = chart('bass', tones);
  for (const tone of tones) {
    const [note] = near(notes, tone.t);
    assert.ok(note, `note at ${tone.t}`);
    assert.equal(note.type, 'hold', `hold at ${tone.t}`);
    assert.ok(note.length > 0.7 && note.length <= 1.1, `length ${note.length}`);
  }
});

test('a short bass note followed by a rest stays a tap', () => {
  const tones = [0, 1, 2, 3, 4].map((k) => ({ t: 1 + k * 3, len: 0.3, pitch: 40 }));
  for (const note of chart('bass', tones)) assert.equal(note.type, 'tap');
});

/** A steady level with a weak onset on every beat: the shape of notes over a pad. */
function detectOverPad(events: SourceEvent[], profile = PROFILES.other) {
  const frames = 800;
  const lines = Array.from({ length: 40 }, (_, i) => 0.5 + i * 0.125);
  const f = {
    flux: new Float32Array(frames), attack: new Float32Array(frames),
    rms: new Float32Array(frames).fill(0.1), loud: 0.1, activity: 1,
  };
  for (let i = 0; i < 40; i += 4) {
    const frame = Math.round(lines[i] * FPS);
    f.flux[frame] = f.attack[frame] = 1.8;
  }
  return detectSlots(f, events, { beats: [], lines, period: BEAT }, profile).filter((s) => s.on);
}

const onBeats = (pitch: (k: number) => number): SourceEvent[] =>
  Array.from({ length: 10 }, (_, k) => ({ onset: 0.5 + k * BEAT, offset: 0.9 + k * BEAT, pitch: pitch(k) }));

test('a melody moving over a held pad keeps every new pitch', () => {
  assert.equal(detectOverPad(onBeats((k) => 60 + (k % 4) * 2)).length, 10);
  // The same pitch re-reported over a level that never drops is still one ringing note.
  assert.equal(detectOverPad(onBeats(() => 60)).length, 1);
});

test('a quiet passage that is transcribed still gets notes', () => {
  const loud = Array.from({ length: 12 }, (_, i) => ({ t: 1 + i * BEAT, len: 0.3, pitch: 64, amp: 0.4 }));
  const quiet = Array.from({ length: 8 }, (_, i) => ({ t: 9 + i * BEAT, len: 0.3, pitch: 64, amp: 0.08 }));
  const notes = chart('other', [...loud, ...quiet]);
  const found = quiet.filter((q) => near(notes, q.t).length).length;
  assert.ok(found >= 6, `${found}/8 quiet notes charted`);
});

test('an octave ghost does not steer the piano lane', () => {
  const events = onBeats((k) => 60 + (k % 4) * 2);
  const ghosts = events.map((e) => ({ ...e, pitch: e.pitch! + 12 }));
  const roots = detectOverPad([...events, ...ghosts], PROFILES.piano).map((s) => s.root);
  assert.ok(roots.length > 0 && roots.every((r) => r < 72), `roots ${roots}`);
});

/** Three identical bars, except that the last one lacks the note on beat 3. */
function repeatedBars(heard: boolean): Slot[] {
  return Array.from({ length: 48 }, (_, i) => {
    const on = i % 4 === 0 && !(i === 40);
    return { i, t: i * 0.125, strength: 1, level: 0.8, on, chord: false, root: on ? 40 : -1, heard: on || (i === 40 && heard) };
  });
}

function afterRepeats(heard: boolean): number {
  const frames = 2000;
  const f = {
    flux: new Float32Array(frames), attack: new Float32Array(frames),
    rms: new Float32Array(frames).fill(0.1), loud: 0.1, activity: 1,
  };
  const grid = { beats: [], lines: [], period: BEAT };
  return finishPitched(repeatedBars(heard), f, new Float32Array(SR), [], grid, PROFILES.bass, 0, 5)
    .filter((s) => Math.abs(s.t - 40 * 0.125) < 0.01).length;
}

test('repeated bars do not invent a bass note that this bar never played', () => {
  assert.equal(afterRepeats(false), 0);
  assert.equal(afterRepeats(true), 1);
});
