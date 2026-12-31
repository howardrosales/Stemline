/** Bass evidence rules: quiet passages, slides, thumps and unwritten pitches. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chartSongFromAudio } from '.';
import { validateAnalysisJson } from '../../audio/zip/analysis';
import { dropBassThumps, fillBassPitches, foldBassSlides } from './bassWitness';
import type { SourceEvent } from './common';
import { FPS, SR } from './dsp';

interface Tone {
  t: number;
  len: number;
  pitch: number;
  amp?: number;
}

const BEAT = 0.5;

/** A plucked string: quick attack with some pick noise, then decay. */
function render(tones: Tone[], seconds: number): Float32Array {
  const pcm = new Float32Array(seconds * SR);
  let seed = 7;
  const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5;
  for (const { t, len, pitch, amp = 0.3 } of tones) {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(t * SR);
    for (let i = 0; i < len * SR && start + i < pcm.length; i++) {
      const s = i / SR;
      const env = Math.min(1, s / 0.006, (len - s) / 0.03) * Math.exp(-1.6 * s);
      const x = (2 * Math.PI * hz * i) / SR;
      const pick = s < 0.008 ? 2 * noise() : 0;
      pcm[start + i] += amp * env * (Math.sin(x) + 0.5 * Math.sin(2 * x) + 0.25 * Math.sin(3 * x) + pick);
    }
  }
  return pcm;
}

const written = (tones: Tone[]): SourceEvent[] =>
  tones.map((n) => ({ onset: n.t, offset: n.t + n.len, pitch: n.pitch, velocity: 90, agree: 2 }));

function chart(tones: Tone[], events: SourceEvent[], candidates?: SourceEvent[], laneCount: 4 | 5 = 5) {
  const seconds = Math.ceil(Math.max(...tones.map((n) => n.t + n.len))) + 2;
  const beats = Array.from({ length: seconds / BEAT }, (_, i) => i * BEAT);
  return chartSongFromAudio({
    pcm: { bass: render(tones, seconds) },
    events: { bass: events },
    candidates: candidates && { bass: candidates },
    bpm: 120,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    duration: seconds,
    laneCount,
  }).stems.bass!;
}

/** Quarter notes from 2 s that never settle into a repeating bar. */
const walk: Tone[] = Array.from({ length: 24 }, (_, i) => ({
  t: 2 + i * BEAT,
  len: 0.45,
  pitch: [28, 31, 33, 35, 36, 38, 40, 43][(i * 3) % 8],
}));

test('a written verse far quieter than the chorus is still charted', () => {
  const riff = [28, 31, 33, 35];
  const verse = Array.from({ length: 16 }, (_, i) => ({ t: 2 + i * BEAT, len: 0.45, pitch: riff[i % 4], amp: 0.036 }));
  const chorus = Array.from({ length: 64 }, (_, i) => ({ t: 10 + i * 0.25, len: 0.23, pitch: riff[i % 4] }));
  const tones = [...verse, ...chorus];
  const inVerse = chart(tones, written(tones)).filter((n) => n.spotTime < 9.9);
  assert.equal(inVerse.length, verse.length);
});

test('a slide written in pieces joins its note; a plucked or slow run does not', () => {
  const head = { onset: 1, offset: 2, pitch: 28 };
  const pieces = [0, 1, 2].map((k) => ({ onset: 2 + k * 0.1, offset: 2.1 + k * 0.1, pitch: 29 + k }));
  const folded = foldBassSlides([head, ...pieces], () => false);
  assert.deepEqual(folded, [{ ...head, offset: pieces[2].offset }]);
  // Plucked: every piece has an attack.
  assert.equal(foldBassSlides([head, ...pieces], () => true).length, 4);
  // One step is a hammer-on, which is played.
  assert.equal(foldBassSlides([head, pieces[0]], () => false).length, 2);
  // 16ths at 120 BPM are long enough to be notes of their own.
  const run = [0, 1, 2, 3].map((k) => ({ onset: 1 + k * 0.125, offset: 1.125 + k * 0.125, pitch: 28 + k }));
  assert.equal(foldBassSlides(run, () => false).length, 4);
  // A line that turns back on itself is not a slide.
  const trill = [head, pieces[0], { ...pieces[1], pitch: 28 }, pieces[2]];
  assert.equal(foldBassSlides(trill, () => false).length, 4);
});

/** Loud thumps in the gaps between half-second bass notes. */
const thumpSong = () => {
  const line: Tone[] = Array.from({ length: 32 }, (_, i) => ({ t: 2 + i, len: 0.4, pitch: [28, 33, 31, 35][i % 4] }));
  const thumps = line.map((n) => ({ t: n.t + 0.5, len: 0.06, pitch: 28 }));
  return { line, thumps, all: [...line, ...thumps].sort((a, b) => a.t - b.t) };
};

test('unwritten thumps are dropped where the transcription follows the part', () => {
  const { line, all } = thumpSong();
  for (const lanes of [4, 5] as const) {
    const notes = chart(all, written(line), undefined, lanes);
    assert.equal(notes.length, line.length, `${lanes} lanes`);
    notes.forEach((n) => assert.ok(line.some((x) => Math.abs(x.t - n.spotTime) < 0.06)));
  }
});

test('a short note either transcriber wrote stays, and so does everything without one', () => {
  const { line, thumps, all } = thumpSong();
  assert.equal(chart(all, written(line), written(thumps)).length, all.length);
  assert.equal(chart(all, []).length, all.length);
});

test('a short sound is not judged by a transcription that is missing the notes around it', () => {
  const rms = new Float32Array(20 * FPS);
  const slots = Array.from({ length: 16 }, (_, i) => ({ t: 1 + i, on: true, heard: true }));
  // Even notes ring for half a second; odd ones are clicks.
  slots.forEach((s, i) => rms.fill(1, Math.round(s.t * FPS), Math.round((s.t + (i % 2 ? 0.02 : 0.5)) * FPS)));
  const ringing = slots.filter((_, i) => !(i % 2)).map((s) => s.t);
  dropBassThumps(slots, ringing.filter((_, i) => i % 2), { rms });
  assert.ok(slots.every((s) => s.on));
  dropBassThumps(slots, ringing, { rms });
  assert.ok(slots.every((s, i) => i % 2 || s.on), 'every ringing note stays');
  assert.deepEqual([7, 9].map((i) => slots[i].on || slots[i].heard), [false, false]);
});

test('a note with no written pitch asks the second model, then the audio', () => {
  const hits = [{ t: 1, root: 40 }, { t: 2, root: -1 }, { t: 3, root: -1 }, { t: 4, root: -1 }];
  fillBassPitches(hits, [{ onset: 2.02, pitch: 43 }], (t) => (t === 3 ? 62 : -1));
  // The audio's 62 is an octave out: it is read next to the 43 before it.
  assert.deepEqual(hits.map((h) => h.root), [40, 43, 50, -1]);
});

test('a passage the transcription missed follows the line, not one lane', () => {
  for (const lanes of [4, 5] as const) {
    for (const second of [undefined, written(walk.slice(2))]) {
      const notes = chart(walk, written(walk.slice(0, 2)), second, lanes);
      assert.equal(notes.length, walk.length);
      assert.equal(new Set(notes.map((n) => n.lane)).size, lanes, `${lanes} lanes`);
    }
  }
});

test('analysis.json keeps the second model\'s bass notes and nothing malformed', () => {
  const base = { duration: 10, events: { bass: [] } };
  const out = validateAnalysisJson({
    ...base,
    candidates: { bass: [{ onset: 1, offset: 2, pitch: 40 }, { onset: 'x', pitch: 40 }, null], drums: [] },
  });
  assert.deepEqual(out.candidates, { bass: [{ onset: 1, offset: 2, pitch: 40 }] });
  assert.equal('candidates' in validateAnalysisJson(base), false);
  assert.equal('candidates' in validateAnalysisJson({ ...base, candidates: {} }), false);
});
