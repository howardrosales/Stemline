/** Drums charted as played (revision 31), end to end through the real charter. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { applyTranscription } from './charter/drumTranscription';
import type { DrumHit, DrumKind } from './charter/drums';

const SR = 22050;
const KICK = 36;
const SNARE = 38;
const HAT = 42;
const FLOOR = 41;
const RIDE = 51;
/** [16th in the bar, General MIDI class] */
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
            : e.class === HAT || e.class === RIDE
              ? high * 0.25 * Math.exp(-t * (e.class === RIDE ? 30 : 90))
              : Math.sin(2 * Math.PI * 95 * t) * Math.exp(-t * 16) + n * 0.2 * Math.exp(-t * 40);
      out[at + i] += v * 0.4;
    }
  }
  return out;
}

/** Each bar as the 16ths struck on each of the four lanes. */
function chart(bpm: number, bars: Bar[]): number[][][] {
  const step = 60 / bpm / 4;
  const lead = 0.5;
  const events = bars
    .flatMap((bar, b) => bar.map(([at, cls]) => ({ onset: lead + (b * 16 + at) * step, class: cls, velocity: 100 })))
    .sort((a, b) => a.onset - b.onset);
  const duration = lead + bars.length * 16 * step + 1;
  const notes = chartSongFromAudio({
    pcm: { drums: render(events, duration) },
    events: { drums: events },
    bpm,
    beats: Array.from({ length: bars.length * 4 + 1 }, (_, i) => lead + i * 4 * step),
    downbeats: bars.map((_, b) => lead + b * 16 * step),
    duration,
    laneCount: 4,
  }).stems.drums!;
  const out = bars.map((): number[][] => [[], [], [], []]);
  for (const n of notes) {
    const at = Math.round((n.spotTime - lead) / step);
    out[Math.floor(at / 16)]?.[n.lane].push(at % 16);
  }
  for (const bar of out) for (const lane of bar) lane.sort((a, b) => a - b);
  return out;
}

const on = (ats: number[], cls: number): Bar => ats.map((at) => [at, cls]);
const EIGHTHS = [0, 2, 4, 6, 8, 10, 12, 14];
const ALL = Array.from({ length: 16 }, (_, i) => i);
const BACKBEAT: Bar = [...on([0, 8], KICK), ...on([4, 12], SNARE)];
const ROCK: Bar = [...on(EIGHTHS, HAT), ...BACKBEAT];
const times = <T>(n: number, x: T) => Array.from({ length: n }, () => x);

test('a syncopated kick and snare are charted as played', () => {
  const kicks = [0, 3, 6, 10, 11];
  const snares = [4, 7, 12, 15];
  const bar = chart(120, times(8, [...on(EIGHTHS, HAT), ...on(kicks, KICK), ...on(snares, SNARE)]))[3];
  assert.deepEqual([bar[0], bar[1]], [kicks, snares]);
});

test('16th hi-hats stay 16ths until they are too fast for one pad', () => {
  const groove: Bar = [...on(ALL, HAT), ...BACKBEAT];
  assert.deepEqual(chart(100, times(8, groove))[3][2], ALL.filter((at) => at % 4 !== 0));
  assert.deepEqual(chart(160, times(8, groove))[3][2], [2, 6, 10, 14]);
});

test('a fast song keeps its 8th hi-hat', () => {
  assert.deepEqual(chart(168, times(8, ROCK))[3][2], [2, 6, 10, 14]);
});

test('the ride moves to the cymbal side, only when there is a hi-hat to leave', () => {
  const ride: Bar = [...on(EIGHTHS, RIDE), ...BACKBEAT];
  const both = chart(110, [...times(4, ROCK), ...times(4, ride)]);
  assert.deepEqual([both[2][2], both[2][3]], [[2, 6, 10, 14], []]);
  assert.deepEqual([both[6][2], both[6][3]], [[], [2, 6, 10, 14]]);
  assert.deepEqual(chart(110, times(8, ride))[3][2], [2, 6, 10, 14]);
});

test('the hi-hat is not carried into a fill', () => {
  const fill: Bar = [...ROCK.filter(([at]) => at < 12), ...on([12, 13, 15], FLOOR)];
  const bar = chart(110, [ROCK, ROCK, ROCK, fill, ROCK, ROCK, ROCK, fill])[3];
  assert.deepEqual(bar[2].filter((at) => at >= 12), []);
  assert.deepEqual(bar[3], [12, 13, 15]);
});

/** Bars of loud backbeats, then a bar of 16th snare at the given velocities. */
function snareBar(velocity: (i: number) => number): number[] {
  const hits: DrumHit[] = Array.from({ length: 64 }, (_, i) => ({
    i, t: i * 0.125, on: true, level: 0.5, kinds: new Set<DrumKind>(), attack: true,
    said: new Set<DrumKind>(), ghosts: new Set<DrumKind>(), strength: 0, trusted: false,
  }));
  const events = [
    ...Array.from({ length: 6 }, (_, b) => ({ onset: b, class: SNARE, velocity: 100 })),
    ...ALL.map((i) => ({ onset: 6 + i * 0.125, class: SNARE, velocity: velocity(i) })),
  ];
  applyTranscription(hits, events, 0, 0.5, () => true);
  return ALL.filter((i) => hits[48 + i].kinds.has('snare'));
}

test('a snare build-up is charted from its soft first stroke, level ghost notes are not', () => {
  assert.deepEqual(snareBar((i) => 25 + i * 6), ALL);
  assert.deepEqual(snareBar((i) => (i % 4 === 0 ? 100 : 20)), [0, 4, 8, 12]);
  // Accents bunched at the end make the average rise, not the ghost strokes.
  assert.deepEqual(snareBar((i) => (i === 0 || i > 11 ? 100 : 20)), [0, 12, 13, 14, 15]);
});
