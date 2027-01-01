/** The two-thumb drum charting habits, alone and end to end through the real charter. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { highTomTest, padsFor, ridingCrashLines, singleNoteFills } from './charter/drumHands';
import { CHART_REVISION, HAND_DRUMS_REVISION } from './charter/charterVersion';
import { drumLanes, DrumKind } from './charter/drums';
import { drumThumbs } from './charter/drumPlayability';

const SR = 22050;
const KICK = 36;
const SNARE = 38;
const HAT = 42;
const CRASH = 49;
const FLOOR = 41;
const MID = 47;
const HIGH = 50;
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
      const tone = e.class === HIGH ? 190 : e.class === MID ? 140 : 95;
      const v =
        e.class === KICK
          ? Math.sin(phase) * Math.exp(-t * 18)
          : e.class === SNARE
            ? n * 0.6 * Math.exp(-t * 22) + Math.sin(2 * Math.PI * 200 * t) * 0.5 * Math.exp(-t * 20)
            : e.class === HAT
              ? high * 0.25 * Math.exp(-t * 90)
              : e.class === CRASH
                ? high * 0.3 * Math.exp(-t * 6)
                : Math.sin(2 * Math.PI * tone * t) * Math.exp(-t * 16) + n * 0.2 * Math.exp(-t * 40);
      out[at + i] += v * 0.4;
    }
  }
  return out;
}

/** Each bar as a map of 16th -> lanes, lowest first. */
function chart(bpm: number, bars: Bar[]): Array<Record<number, number[]>> {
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
  }).stems.drums!;
  const out = bars.map((): Record<number, number[]> => ({}));
  for (const n of notes) {
    const at = Math.round((n.spotTime - lead) / step);
    const bar = out[Math.floor(at / 16)];
    if (bar) (bar[at % 16] ??= []).push(n.lane);
  }
  for (const bar of out) for (const lanes of Object.values(bar)) lanes.sort();
  return out;
}

const HATS: Bar = [0, 2, 4, 6, 8, 10, 12, 14].map((at) => [at, HAT]);
const ROCK: Bar = [...HATS, [0, KICK], [4, SNARE], [8, KICK], [12, SNARE]];
const times = <T>(n: number, x: T) => Array.from({ length: n }, () => x);

test('a two-pad hit is one piece for each thumb', () => {
  const pads = drumLanes();
  const all: DrumKind[] = ['kick', 'snare', 'hat', 'tom', 'crash'];
  for (let mask = 1; mask < 32; mask++) {
    const kinds = new Set(all.filter((_, k) => mask & (1 << k)));
    for (const high of [false, true]) {
      const lanes = padsFor(kinds, pads, high);
      assert.ok(lanes.length === 1 || lanes.length === 2);
      if (lanes.length === 2) {
        assert.equal(drumThumbs([lanes[0]]), 1, `${[...kinds]} left`);
        assert.equal(drumThumbs([lanes[1]]), 2, `${[...kinds]} right`);
      }
    }
  }
});

test('kick and snare together are one snare, not two pads on the left', () => {
  const bar: Bar = [...ROCK, [4, KICK], [12, KICK]];
  assert.deepEqual(chart(110, times(8, bar))[3][4], [1]);
});

test('high toms take the lane left of the low ones, only when the kit has both', () => {
  const hits = (cls: number) => times(4, { onset: 0, class: cls });
  const both = highTomTest([...hits(HIGH), ...hits(MID), ...hits(FLOOR)]);
  assert.deepEqual([HIGH, MID, FLOOR, KICK].map(both), [true, true, false, false]);
  const one = highTomTest(hits(HIGH));
  assert.equal(one(HIGH), false);
  // One stray misheard floor tom does not move every other tom.
  assert.equal(highTomTest([...hits(MID), { onset: 0, class: FLOOR }])(MID), false);
});

test('a fill steps down the lanes as single notes, all of them, with no kick chords under it', () => {
  const fill: Bar = [
    ...ROCK.filter(([at]) => at < 8),
    ...([8, 9, 10].map((at) => [at, HIGH]) as Bar),
    ...([11, 12, 13].map((at) => [at, MID]) as Bar),
    [14, FLOOR], [15, FLOOR], [8, KICK], [10, KICK], [12, KICK], [14, KICK],
  ];
  const bar = chart(100, [ROCK, ROCK, ROCK, fill, ROCK, ROCK, ROCK, fill])[3];
  assert.deepEqual([8, 9, 10, 11, 12, 13, 14, 15].map((at) => bar[at]?.join()), [
    '2', '2', '2', '2', '2', '2', '3', '3',
  ]);
});

test('a lone kick and tom keeps both pads when nothing crowds it', () => {
  const out = singleNoteFills([
    { t: 0, lanes: [0, 3], fillLane: 3 },
    { t: 0.5, lanes: [0, 3], fillLane: 3 },
    { t: 0.62, lanes: [3], fillLane: 3 },
  ]);
  assert.deepEqual(out.map((s) => s.lanes), [[0, 3], [3], [3]]);
});

test('a ridden crash is a chord on the bar line only', () => {
  const ride: Bar = [
    ...([0, 2, 4, 6, 8, 10, 12, 14].map((at) => [at, CRASH]) as Bar),
    [0, KICK], [4, SNARE], [8, KICK], [10, KICK], [12, SNARE],
  ];
  const bar = chart(130, times(8, ride))[3];
  assert.deepEqual(bar, {
    0: [0, 3], 2: [3], 4: [1], 6: [3], 8: [0], 10: [0], 12: [1], 14: [3],
  });
});

test('single crashes and band stabs keep their chords', () => {
  const stabs = [0, 4, 8, 12].map((i) => ({ i, on: true, kinds: new Set<DrumKind>(['kick', 'crash']) }));
  assert.equal(ridingCrashLines(stabs).size, 0);
  const landing: Bar = [...ROCK.filter(([at]) => at !== 0), [0, KICK], [0, CRASH]];
  assert.deepEqual(chart(110, [ROCK, ROCK, ROCK, landing, ROCK])[3][0], [0, 3]);
});

test('drum hand rules revision is active', () => {
  assert.ok(CHART_REVISION >= HAND_DRUMS_REVISION);
});
