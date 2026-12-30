/** Hand-charting rules for guitar, on small synthesized stems. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { GUITAR_LIMITS } from './charter/bass';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';
import { isLegato, strokeAt, voicingOf } from './charter/guitar';
import type { LaneCount } from './types';

interface Stroke {
  t: number;
  len: number;
  pitches: number[];
  /** Slurred: fades in, so there is no pick attack. */
  soft?: boolean;
}

/** `bars` bars of 4/4, starting at 1 s. `bar` lists [16th, pitches, length in 16ths, soft]. */
function part(bpm: number, bars: number, bar: Array<[number, number[], number?, boolean?]>) {
  const six = 15 / bpm;
  const strokes: Stroke[] = [];
  for (let k = 0; k < bars; k++) {
    for (const [at, pitches, len = 1, soft] of bar) {
      strokes.push({ t: 1 + (k * 16 + at) * six, len: len * six * 0.95, pitches, soft });
    }
  }
  return { bpm, strokes, duration: 2 + bars * 16 * six, bars };
}

/** Picked strings: a few harmonics, a click on the attack and a slow decay. */
function render(strokes: Stroke[], duration: number): Float32Array {
  const pcm = new Float32Array(Math.round(duration * SR));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const { t, len, pitches, soft } of strokes) {
    for (const pitch of pitches) {
      const hz = 440 * 2 ** ((pitch - 69) / 12);
      const start = Math.round(t * SR);
      const n = Math.round(len * SR);
      for (let i = 0; i < n && start + i < pcm.length; i++) {
        const edge = Math.min(1, i / ((soft ? 0.02 : 0.003) * SR), (n - i) / (0.01 * SR));
        const x = (2 * Math.PI * hz * i) / SR;
        let v = 0;
        for (let h = 1; h <= 6; h++) v += Math.sin(h * x) / h;
        const click = !soft && i < 200 ? noise() * 0.8 : 0;
        pcm[start + i] += (0.18 * edge * Math.exp(-i / SR / 1.5) * (v + click)) / Math.sqrt(pitches.length);
      }
    }
  }
  return pcm;
}

const transcribed = (strokes: Stroke[]): SourceEvent[] =>
  strokes.flatMap((s) => s.pitches.map((pitch) => ({ onset: s.t, offset: s.t + s.len, pitch, velocity: 80 })));

function chart(song: ReturnType<typeof part>, laneCount: LaneCount = 4, events = transcribed(song.strokes)) {
  const beat = 60 / song.bpm;
  const notes = chartSongFromAudio({
    pcm: { guitar: render(song.strokes, song.duration) },
    events: { guitar: events },
    bpm: song.bpm,
    beats: Array.from({ length: song.bars * 4 + 1 }, (_, i) => 1 + i * beat),
    downbeats: Array.from({ length: song.bars }, (_, i) => 1 + i * 4 * beat),
    duration: song.duration,
    laneCount,
  }).stems.guitar!;
  const byTime = new Map<number, typeof notes>();
  for (const n of notes) byTime.set(n.spotTime, [...(byTime.get(n.spotTime) ?? []), n]);
  return [...byTime].sort((a, b) => a[0] - b[0]).map(([t, list]) => ({ t, list, lanes: list.map((n) => n.lane).join() }));
}

const run16 = (pitches: number[]) =>
  Array.from({ length: 16 }, (_, i) => [i, [pitches[i % pitches.length]]] as [number, number[]]);
const eighths = (pitches: number[]) => pitches.map((p, i) => [i * 2, [p], 2] as [number, number[], number]);

for (const [name, song] of [
  ['a 16th solo at 150 BPM', part(150, 8, run16([64, 66, 67, 69]))],
  ['a 16th solo at 120 BPM', part(120, 8, run16([64, 67, 71, 67]))],
  ['a 16th tremolo at 130 BPM', part(130, 8, run16([64]))],
] as const) {
  test(`two thumbs can play ${name}`, () => {
    for (const lanes of [4, 5] as const) {
      const out = chart(song, lanes);
      const { minGap, burst, sustained, fastGap, maxRun, maxRepeat } = GUITAR_LIMITS;
      let run = 1;
      let jack = 1;
      out.forEach((o, i) => {
        const prev = out[i - 1];
        // Notes move onto their attacks after thinning: allow that much.
        if (prev) assert.ok(o.t - prev.t >= minGap - 0.02, `gap ${o.t - prev.t}`);
        const fast = prev && o.t - prev.t < fastGap;
        run = fast ? run + 1 : 1;
        jack = fast && prev.lanes === o.lanes ? jack + 1 : 1;
        assert.ok(run <= maxRun, `run of ${run}`);
        assert.ok(jack <= maxRepeat, `${jack} in a row on one lane`);
        assert.ok(out.filter((x) => x.t >= o.t && x.t < o.t + 0.98).length <= burst);
        assert.ok(out.filter((x) => x.t >= o.t && x.t < o.t + 3.98).length <= sustained * 4);
      });
      assert.ok(out.length / (song.duration - 2) > 3.5, 'still a challenge');
    }
  });
}

test('a single-note line is not charted as chords, and legato notes are kept', () => {
  const notes = [60, 62, 64, 65, 67, 65, 64, 62];
  const song = part(120, 8, notes.map((p, i) => [i * 2, [p], 2, i % 2 === 1]));
  const out = chart(song);
  assert.equal(out.length, song.strokes.length);
  for (const o of out) assert.equal(o.list.length, 1);
});

test('chord stabs stay chords and the chugged note between them stays single', () => {
  const song = part(116, 8, [
    [0, [40, 47, 52], 4], [4, [40], 2], [6, [40], 2], [8, [40, 47, 52], 4], [12, [40], 2], [14, [40], 2],
  ]);
  const out = chart(song);
  assert.equal(out.length, song.strokes.length);
  out.forEach((o, i) => assert.equal(o.list.length, song.strokes[i].pitches.length > 1 ? 2 : 1, `stroke ${i}`));
});

test('a chord the transcriber only half hears is still charted the same way', () => {
  const song = part(110, 12, [[0, [40, 47], 4], [8, [43, 50], 4]]);
  // Every third stroke loses its fifth.
  let k = 0;
  const events = transcribed(song.strokes).filter((e) => !((e.pitch === 47 || e.pitch === 50) && k++ % 3 === 0));
  for (const o of chart(song, 4, events)) assert.equal(o.list.length, 2);
});

test('the same note keeps its lane, higher is further right, and repeats look alike', () => {
  const riff = [52, 55, 57, 55, 59, 57, 55, 52];
  for (const lanes of [4, 5] as const) {
    const out = chart(part(140, 8, eighths(riff)), lanes);
    const bars = Array.from({ length: 8 }, (_, b) => out.slice(b * 8, b * 8 + 8).map((o) => Number(o.lanes)));
    for (const bar of bars) assert.deepEqual(bar, bars[0]);
    riff.forEach((p, i) =>
      riff.forEach((q, j) => {
        if (p === q) assert.equal(bars[0][i], bars[0][j]);
        else if (p < q) assert.ok(bars[0][i] < bars[0][j], `${p} left of ${q}`);
      })
    );
  }
});

test('a chord left to ring into a rest is held', () => {
  for (const o of chart(part(120, 6, [[0, [45, 52, 57], 8]]))) assert.equal(o.list[0].type, 'hold');
});

test('one stroke is one note or one chord; overtones and neighbours are not', () => {
  const events: SourceEvent[] = [
    { onset: 1, offset: 1.1, pitch: 60 },
    { onset: 1.06, offset: 1.2, pitch: 67 },
  ];
  assert.equal(strokeAt(events, 1).length, 1);
  assert.equal(voicingOf([40, 47, 52]), 'chord');
  assert.equal(voicingOf([40]), 'single');
  assert.equal(voicingOf([40, 52]), undefined);
});

test('only a fretting-hand move out of one note counts as a hammer-on', () => {
  const after = (pitch: number, start = 1.25): SourceEvent[] => [
    { onset: 1, offset: 1.25, pitch: 60 },
    { onset: start, offset: start + 0.2, pitch },
  ];
  assert.ok(isLegato(after(62), 1.25, 0.05));
  assert.ok(!isLegato(after(60), 1.25, 0.05), 'same note');
  assert.ok(!isLegato(after(72), 1.25, 0.05), 'octave ghost');
  assert.ok(!isLegato(after(62, 1.6), 1.6, 0.05), 'picked after a rest');
});
