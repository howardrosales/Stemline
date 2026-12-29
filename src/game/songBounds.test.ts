import assert from 'node:assert/strict';
import test from 'node:test';
import { analyseBounds, applyBounds, finishTime } from './songBounds';
import type { ChartNote, HighwaySong, SongSection } from './types';

const SR = 22050;

function noise(seed = 1): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function track(seconds: number) {
  const pcm = new Float32Array(Math.round(seconds * SR));
  const random = noise();
  const add = (from: number, to: number, f: (t: number) => number) => {
    for (let i = Math.round(from * SR); i < Math.min(pcm.length, Math.round(to * SR)); i++) {
      pcm[i] += f(i / SR - from);
    }
  };
  return {
    pcm,
    hiss: (from: number, to: number, level: number) => add(from, to, () => random() * level),
    chord: (from: number, to: number, level: number) =>
      add(from, to, (t) => (level / 2) * [220, 277, 330, 440].reduce((a, hz) => a + Math.sin(2 * Math.PI * hz * t), 0)),
    drums: (from: number, to: number, level: number, every = 0.5) =>
      add(from, to, (t) => random() * level * Math.exp(-(t % every) * 30)),
  };
}

const bounds = (pcm: Float32Array, sections: SongSection[] = []) =>
  analyseBounds(pcm, SR, sections, pcm.length / SR);

test('lead-in hiss is not the start of the song', () => {
  const t = track(60);
  t.hiss(0, 8, 0.04);
  t.drums(8, 60, 0.8);
  t.chord(8, 60, 0.2);
  assert.ok(Math.abs(bounds(t.pcm).start - 8) < 0.3, String(bounds(t.pcm).start));
});

test('a quiet pitched intro is kept', () => {
  const t = track(60);
  t.chord(0, 15, 0.02);
  t.drums(15, 60, 0.8);
  t.chord(15, 60, 0.25);
  assert.equal(bounds(t.pcm).start, 0);
});

test('a drum count-in at the top is kept', () => {
  const t = track(60);
  t.drums(0, 60, 0.7);
  assert.equal(bounds(t.pcm).start, 0);
});

test('a slow lone kick is a pulse, not noise', () => {
  const t = track(60);
  t.drums(0, 12, 0.6, 1);
  t.drums(12, 60, 0.8);
  t.chord(12, 60, 0.25);
  assert.equal(bounds(t.pcm).start, 0);
});

test('a single thump before the song does not start it', () => {
  const t = track(60);
  t.drums(1, 1.3, 0.8);
  t.drums(9, 60, 0.8);
  t.chord(9, 60, 0.2);
  assert.ok(Math.abs(bounds(t.pcm).start - 9) < 0.3, String(bounds(t.pcm).start));
});

test('SongFormer silence raises the bar for faint sound before the song', () => {
  const t = track(60);
  t.chord(0, 10, 0.012);
  t.drums(10, 60, 0.8);
  t.chord(10, 60, 0.25);
  assert.equal(bounds(t.pcm).start, 0);
  const heard = bounds(t.pcm, [{ start: 0, end: 10, label: 'silence' }]);
  // Within SongFormer's boundary tolerance.
  assert.ok(heard.start > 9 && heard.start <= 10, String(heard.start));
});

test('a long silent tail ends where the music does', () => {
  const t = track(90);
  t.drums(0, 60, 0.8);
  t.chord(0, 60, 0.25);
  t.hiss(60, 90, 0.002);
  assert.ok(Math.abs(bounds(t.pcm).end - 60) < 0.6, String(bounds(t.pcm).end));
});

test('a quiet pitched fade at the end still counts as music', () => {
  const t = track(60);
  t.drums(0, 45, 0.8);
  t.chord(0, 45, 0.25);
  t.chord(45, 60, 0.015);
  assert.equal(bounds(t.pcm).end, 60);
});

const note = (spotTime: number): ChartNote => ({
  id: `n${spotTime}`,
  stem: 'drums',
  spotTime,
  lane: 0,
  type: 'tap',
  length: 0,
});

const song = (duration: number, times: number[], sections: SongSection[] = []): HighwaySong => ({
  id: 's',
  title: 'S',
  bpm: 120,
  duration,
  beats: [],
  downbeats: [],
  sections,
  stems: { drums: times.map(note), bass: [], guitar: [], piano: [], other: [] },
});

test('notes in the lead-in noise are removed', () => {
  const times = [1, 3, ...Array.from({ length: 40 }, (_, i) => 8 + i)];
  const out = applyBounds(song(60, times), { v: 1, start: 8, end: 60 });
  assert.equal(out.stems.drums.length, 40);
  assert.equal(out.stems.drums[0].spotTime, 8);
});

test('a result that would gut the chart is not believed', () => {
  const times = Array.from({ length: 20 }, (_, i) => i);
  const out = applyBounds(song(60, times), { v: 1, start: 15, end: 60 });
  assert.equal(out.stems.drums.length, 20);
  assert.equal(out.bounds?.start, 0);
});

test('the run finishes early only when the wait would be long', () => {
  const long = { ...song(200, [10, 150]), bounds: { v: 1, start: 0, end: 160 } };
  assert.equal(finishTime(long), 162.5);
  const short = { ...song(165, [10, 150]), bounds: { v: 1, start: 0, end: 160 } };
  assert.equal(finishTime(short), 165);
});

test('the last note is always given time, whatever the audio says', () => {
  const s = { ...song(200, [10, 180]), bounds: { v: 1, start: 0, end: 100 } };
  assert.equal(finishTime(s), 182);
});

test('unmeasured songs fall back on the SongFormer closing silence', () => {
  assert.equal(finishTime(song(200, [10], [{ start: 170, end: 200, label: 'silence' }])), 172.5);
  assert.equal(finishTime(song(200, [10])), 200);
});
