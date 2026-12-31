/** The two-thumb drum charting habits, alone and end to end through the real charter. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { highTomTest, padsFor, ridingCrashLines, singleNoteFills } from './charter/drumHands';
import { CHART_REVISION, HAND_DRUMS_REVISION } from './charter/charterVersion';
import { drumLanes, DrumKind } from './charter/drums';
import { drumThumbs } from './charter/drumPlayability';
import { arrangements } from './tiers';
import type { ChartNote, HighwaySong, LaneCount } from './types';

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
function chart(bpm: number, bars: Bar[], laneCount: LaneCount): Array<Record<number, number[]>> {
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
    laneCount,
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
  for (const count of [4, 5] as LaneCount[]) {
    const pads = drumLanes(count);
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
  }
});

test('kick and snare together are one snare, not two pads on the left', () => {
  const bar: Bar = [...ROCK, [4, KICK], [12, KICK]];
  for (const lanes of [4, 5] as LaneCount[]) {
    assert.deepEqual(chart(110, times(8, bar), lanes)[3][4], [1]);
  }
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

test('a fill steps down the lanes as steady single notes, with no kick chords under it', () => {
  const fill: Bar = [
    ...ROCK.filter(([at]) => at < 8),
    ...([8, 9, 10].map((at) => [at, HIGH]) as Bar),
    ...([11, 12, 13].map((at) => [at, MID]) as Bar),
    [14, FLOOR], [15, FLOOR], [8, KICK], [10, KICK], [12, KICK], [14, KICK],
  ];
  for (const lanes of [4, 5] as LaneCount[]) {
    const bar = chart(100, [ROCK, ROCK, ROCK, fill, ROCK, ROCK, ROCK, fill], lanes)[3];
    assert.deepEqual([8, 9, 10, 11, 12, 13, 14, 15].map((at) => bar[at]?.join()), [
      '2', undefined, '2', undefined, '2', undefined, '3', undefined,
    ]);
  }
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
  for (const lanes of [4, 5] as LaneCount[]) {
    const crash = lanes - 1;
    const bar = chart(130, times(8, ride), lanes)[3];
    assert.deepEqual(bar, {
      0: [0, crash], 2: [crash], 4: [1], 6: [crash], 8: [0], 10: [0], 12: [1], 14: [crash],
    });
  }
});

test('single crashes and band stabs keep their chords', () => {
  const stabs = [0, 4, 8, 12].map((i) => ({ i, on: true, kinds: new Set<DrumKind>(['kick', 'crash']) }));
  assert.equal(ridingCrashLines(stabs).size, 0);
  const landing: Bar = [...ROCK.filter(([at]) => at !== 0), [0, KICK], [0, CRASH]];
  assert.deepEqual(chart(110, [ROCK, ROCK, ROCK, landing, ROCK], 5)[3][0], [0, 4]);
});

/* --------------------------------- tiers ----------------------------------- */

function tierSong(chartRevision: number | undefined): HighwaySong {
  const beats = Array.from({ length: 64 }, (_, i) => i * 0.5);
  const drums: ChartNote[] = beats.map((t, i) => ({
    id: `d${i}`, stem: 'drums', spotTime: t, lane: i % 2 ? 1 : 0, type: 'tap', length: 0,
  }));
  return {
    id: 'x', title: 'x', artist: 'x', duration: 33, bpm: 120, beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    sections: [{ label: 'chorus', start: 0, end: 33 }],
    stems: { drums, bass: [], guitar: [], piano: [] },
    nativeLaneCount: 5, chartRevision,
  } as unknown as HighwaySong;
}

test('harder tiers follow the hand rules only on charts made with them', () => {
  assert.ok(CHART_REVISION >= HAND_DRUMS_REVISION);
  // Kick and snare on every beat: only a same-side accent is on offer.
  const events = () => ({
    drums: Array.from({ length: 64 }, (_, i) => [
      { onset: i * 0.5, class: i % 2 ? SNARE : KICK, velocity: 110 },
      { onset: i * 0.5, class: i % 2 ? KICK : SNARE, velocity: 100 },
      // Off-beat hats, so Encore has enough to add to be offered.
      { onset: i * 0.5 + 0.25, class: HAT, velocity: 100 },
    ]).flat(),
  });
  const sameSide = (song: HighwaySong) => {
    const encore = arrangements(song, events).songs[2];
    assert.ok(encore, 'Encore is offered');
    const hard = encore.stems.drums;
    return hard.filter((n) => hard.some((o) => o !== n && o.spotTime === n.spotTime && o.lane < 2 && n.lane < 2)).length;
  };
  assert.equal(sameSide(tierSong(HAND_DRUMS_REVISION)), 0);
  // An older saved chart keeps the arrangement its bests were set on.
  assert.ok(sameSide(tierSong(HAND_DRUMS_REVISION - 1)) > 0);
});
