/** End to end: synthesized drums with an exact transcription, through the real charter. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { LaneCount } from './types';

const SR = 22050;
const KICK = 36;
const SNARE = 38;
const HAT = 42;
/** [16th in the bar (may be fractional), General MIDI class] */
type Bar = Array<[number, number]>;

function render(events: Array<{ onset: number; class: number }>, duration: number): Float32Array {
  const out = new Float32Array(Math.ceil(duration * SR));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const e of events) {
    const at = Math.round(e.onset * SR);
    let prev = 0;
    let phase = 0;
    for (let i = 0; i < 0.22 * SR && at + i < out.length; i++) {
      const t = i / SR;
      const n = noise();
      const high = n - prev;
      prev = n;
      phase += (2 * Math.PI * (45 + 90 * Math.exp(-t * 40))) / SR;
      const v =
        e.class === KICK
          ? Math.sin(phase) * Math.exp(-t * 18)
          : e.class === SNARE
            ? n * 0.6 * Math.exp(-t * 22) + Math.sin(2 * Math.PI * 200 * t) * 0.5 * Math.exp(-t * 20)
            : high * 0.25 * Math.exp(-t * 90);
      out[at + i] += v * 0.45;
    }
  }
  return out;
}

/** Notes per bar as sorted "16th:lane" strings. */
function chart(bpm: number, bar: Bar, laneCount: LaneCount, bars = 8): string[][] {
  const step = 60 / bpm / 4;
  const lead = 0.5;
  const events = Array.from({ length: bars }, (_, b) =>
    bar.map(([at, cls]) => ({ onset: lead + (b * 16 + at) * step, class: cls, velocity: 100 })),
  )
    .flat()
    .sort((a, b) => a.onset - b.onset);
  const duration = lead + bars * 16 * step + 1;
  const notes = chartSongFromAudio({
    pcm: { drums: render(events, duration) },
    events: { drums: events },
    bpm,
    downbeats: Array.from({ length: bars }, (_, b) => lead + b * 16 * step),
    duration,
    laneCount,
  }).stems.drums!;
  const out = Array.from({ length: bars }, () => [] as string[]);
  for (const n of notes) {
    const at = Math.round((n.spotTime - lead) / step);
    out[Math.floor(at / 16)]?.push(`${at % 16}:${n.lane}`);
  }
  return out;
}

for (const lanes of [4, 5] as LaneCount[]) {
  test(`a syncopated groove keeps its beats, the same in every bar (${lanes} lanes)`, () => {
    const busy: Bar = [0, 2, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15].map((at) => [at, [3, 4, 10, 12, 15].includes(at) ? SNARE : KICK]);
    const bars = chart(125, busy, lanes);
    for (const bar of bars.slice(1)) assert.deepEqual(bar, bars[1]);
    const steps = bars[1].map((n) => Number(n.split(':')[0]));
    for (const beat of [0, 4, 8, 12]) assert.ok(steps.includes(beat), `beat ${beat / 4} missing: ${steps}`);
  });
}

test('a fast double kick loses the same notes in every bar', () => {
  const kicks: Bar = [...Array.from({ length: 16 }, (_, at): [number, number] => [at, KICK]), [4, SNARE], [12, SNARE]];
  const bars = chart(170, kicks, 4);
  for (const bar of bars.slice(1, -1)) assert.deepEqual(bar, bars[1]);
});

test('a slow shuffle keeps its swung hi-hats', () => {
  const swung = (beat: number) => beat * 4 + 8 / 3;
  const shuffle: Bar = [0, 1, 2, 3].flatMap((beat): Bar => [
    [beat * 4, beat % 2 ? SNARE : KICK],
    [beat * 4, HAT],
    [swung(beat), HAT],
  ]);
  for (const bar of chart(80, shuffle, 4).slice(1, -1)) assert.equal(bar.length, 8);
});

const ROCK: Bar = [0, 2, 4, 6, 8, 10, 12, 14].flatMap(
  (at): Bar => [[at, HAT], ...(at % 4 ? [] : ([[at, at % 8 ? SNARE : KICK]] as Bar))],
);

test('a quick rock beat keeps its 8th hats up to 160 bpm, quarters above', () => {
  for (const lanes of [4, 5] as LaneCount[]) {
    assert.equal(chart(140, ROCK, lanes)[3].length, 8);
    assert.equal(chart(160, ROCK, lanes)[3].length, 8);
    assert.equal(chart(168, ROCK, lanes)[3].length, 4);
  }
});

test('a tom fill inside a groove gets no snare that was not played', () => {
  const TOM = 45;
  const fill: Bar = [...ROCK.filter(([at]) => at < 12), [12, TOM], [14, TOM]];
  const events = Array.from({ length: 8 }, (_, b) => (b % 4 === 3 ? fill : ROCK));
  const step = 60 / 110 / 4;
  const played = events.flatMap((bar, b) => bar.map(([at, cls]) => ({ onset: 0.5 + (b * 16 + at) * step, class: cls, velocity: 100 })));
  played.sort((a, b) => a.onset - b.onset);
  const duration = 1.5 + 128 * step;
  const notes = chartSongFromAudio({
    pcm: { drums: render(played, duration) },
    events: { drums: played },
    bpm: 110,
    beats: Array.from({ length: 33 }, (_, i) => 0.5 + i * 4 * step),
    downbeats: Array.from({ length: 8 }, (_, b) => 0.5 + b * 16 * step),
    duration,
    laneCount: 5,
  }).stems.drums!;
  const at = 0.5 + (3 * 16 + 12) * step;
  assert.deepEqual(notes.filter((n) => Math.abs(n.spotTime - at) < step / 2).map((n) => n.lane), [3]);
});

/** 16ths of each bar that take both thumbs. */
const chords = (bar: string[]) => {
  const steps = bar.map((n) => Number(n.split(':')[0]));
  return [...new Set(steps.filter((at, i) => steps.indexOf(at) !== i))];
};

test('8th-note crash and kick chug off the beat above 120 BPM, and only there', () => {
  const stabs: Bar = [0, 2, 4, 6, 8, 10, 12, 14].flatMap((at): Bar => [[at, KICK], [at, 49]]);
  for (const lanes of [4, 5] as LaneCount[]) {
    const fast = chart(140, stabs, lanes)[3];
    assert.deepEqual(chords(fast), [0, 4, 8, 12]);
    // The off-beat keeps the crash: every 8th still has a note.
    assert.ok(fast.includes(`2:${lanes - 1}`), fast.join(' '));
    assert.equal(chords(chart(110, stabs, lanes)[3]).length, 8);
  }
});
