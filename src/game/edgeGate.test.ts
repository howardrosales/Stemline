import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAnalysisJson } from '../audio/zip/analysis';
import { carveSilence, edgeWindows, inQuiet, quietSpans } from './edgeGate';
import { applyBounds } from './songBounds';
import type { ChartNote, HighwaySong, SongSection } from './types';

const SR = 22050;
const DUR = 60;
const SECTIONS: SongSection[] = [
  { start: 0, end: 12, label: 'intro' },
  { start: 12, end: 48, label: 'verse' },
  { start: 48, end: 60, label: 'outro' },
];
const BOUNDS = { start: 0, end: DUR };

function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

const buffer = () => new Float32Array(DUR * SR);

function add(pcm: Float32Array, from: number, to: number, f: (t: number) => number) {
  for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) pcm[i] += f(i / SR - from);
}

/** A struck chord twice a second. */
const strum = (level: number) => (t: number) =>
  (level / 2) * [220, 277, 330].reduce((a, hz) => a + Math.sin(2 * Math.PI * hz * t), 0) * Math.exp(-(t % 0.5) * 4);

const sum = (...parts: Float32Array[]) => parts[0].map((_, i) => parts.reduce((a, p) => a + p[i], 0));

const gate = (pcm: Parameters<typeof quietSpans>[0], ...extra: Float32Array[]) =>
  quietSpans(pcm, sum(...(Object.values(pcm) as Float32Array[]), ...extra), SR, SECTIONS, BOUNDS, DUR);

test('noise in an instrument stem is not the instrument playing', () => {
  const guitar = buffer();
  const random = noise(3);
  add(guitar, 0, 11, () => random() * 0.15);
  add(guitar, 12, 48, strum(0.3));
  add(guitar, 49, 60, () => random() * 0.15);
  const quiet = gate({ guitar });
  for (const t of [1, 5, 10, 50, 55, 59]) assert.ok(inQuiet(quiet, 'guitar', t), `${t}`);
  assert.ok(!inQuiet(quiet, 'guitar', 30));
});

test('bleed under a louder voice or crowd is not played', () => {
  const guitar = buffer();
  add(guitar, 0, 11, strum(0.02));
  add(guitar, 12, 48, strum(0.3));
  const voice = buffer();
  add(voice, 0, 11, strum(0.6));
  const quiet = gate({ guitar }, voice);
  assert.ok(inQuiet(quiet, 'guitar', 2) && inQuiet(quiet, 'guitar', 8));
});

test('a soft intro the instrument really plays is left alone', () => {
  const guitar = buffer();
  add(guitar, 0, 12, strum(0.04));
  add(guitar, 12, 48, strum(0.3));
  add(guitar, 48, 60, strum(0.04));
  const quiet = gate({ guitar });
  for (let t = 0; t < 59.5; t += 0.5) assert.ok(!inQuiet(quiet, 'guitar', t), `${t}`);
});

test('drum hits at the top are kept, a hiss in the drum stem is not', () => {
  const drums = buffer();
  const random = noise(5);
  add(drums, 0, 6, (t) => random() * 0.4 * Math.exp(-(t % 0.5) * 40));
  add(drums, 6, 11, () => random() * 0.08);
  add(drums, 12, 48, (t) => random() * 0.8 * Math.exp(-(t % 0.5) * 30));
  const quiet = gate({ drums });
  for (const t of [0, 0.5, 2, 5.5]) assert.ok(!inQuiet(quiet, 'drums', t), `${t}`);
  assert.ok(inQuiet(quiet, 'drums', 8.5));
});

test('the middle of a song is never judged', () => {
  const guitar = buffer();
  const quiet = gate({ guitar });
  assert.ok(inQuiet(quiet, 'guitar', 3));
  assert.ok(!inQuiet(quiet, 'guitar', 30));
});

test('edge windows follow the sections but stay near the ends', () => {
  assert.deepEqual(edgeWindows(SECTIONS, BOUNDS, DUR), { intro: 12, outro: 48 });
  assert.deepEqual(edgeWindows([], BOUNDS, DUR), { intro: 8, outro: 48 });
  assert.deepEqual(edgeWindows([{ start: 0, end: 50, label: 'intro' }], BOUNDS, DUR), { intro: 21, outro: 48 });
});

test('silence lost in fusing the structure models is carved back', () => {
  const out = carveSilence([{ start: 0, end: 20, label: 'intro' }], [{ start: 0, end: 7, label: 'silence' }]);
  assert.deepEqual(out.map((s) => [s.label, s.start, s.end]), [['silence', 0, 7], ['intro', 7, 20]]);
});

test('analysis.json keeps SongFormer silence, also when tidied twice', () => {
  const raw = {
    duration: 60,
    events: {},
    sectionsByModel: {
      songformer: [
        { start: 0, end: 7, label: 'silence' },
        { start: 7, end: 60, label: 'verse' },
      ],
    },
  };
  const once = validateAnalysisJson(raw);
  assert.deepEqual(once.heardSilence, [{ start: 0, end: 7, label: 'silence' }]);
  assert.deepEqual(validateAnalysisJson(once).heardSilence, once.heardSilence);
});

const note = (spotTime: number, length = 0): ChartNote => ({
  id: `n${spotTime}`,
  stem: 'guitar',
  spotTime,
  lane: 0,
  type: length ? 'hold' : 'tap',
  length,
});

const song = (notes: ChartNote[]): HighwaySong => ({
  id: 's',
  title: 'S',
  bpm: 120,
  duration: DUR,
  beats: [],
  downbeats: [],
  sections: [],
  stems: { drums: [], bass: [], guitar: notes, piano: [] },
});

test('many bad notes are all removed, not kept because there are many', () => {
  const times = Array.from({ length: 30 }, (_, i) => i + 0.5);
  const out = applyBounds(song(times.map((t) => note(t))), { v: 2, start: 12, end: DUR, quiet: { guitar: [[0, 12]] } });
  assert.equal(out.stems.guitar.length, 18);
  assert.equal(out.bounds?.start, 12);
});

test('a gate that would take most of the chart is not believed', () => {
  const times = Array.from({ length: 20 }, (_, i) => i);
  const out = applyBounds(song(times.map((t) => note(t))), { v: 2, start: 0, end: DUR, quiet: { guitar: [[0, 15]] } });
  assert.equal(out.stems.guitar.length, 20);
  assert.equal(out.bounds?.quiet, undefined);
});

test('a sustain does not ring on past the end of the music', () => {
  const notes = [...Array.from({ length: 10 }, (_, i) => note(i + 1)), note(39, 8)];
  const out = applyBounds(song(notes), { v: 2, start: 0, end: 42 });
  assert.equal(out.stems.guitar[10].length, 3.5);
});
