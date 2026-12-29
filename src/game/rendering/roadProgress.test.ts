import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SongRecord } from '../../audio/runRecords';
import { DEMO_SONGS } from '../demoSongs';
import { EngineFeedbackEvent, HighwaySong, SPATIAL_STEM_ORDER } from '../types';
import { TRAIL_LENGTH } from './roadGrowth';
import { SPECTACLES, SpectacleDeck } from './roadEvents';
import {
  IDLE_ROAD,
  MAX_ROAD_LEVEL,
  RoadProgress,
  RunState,
  levelThreshold,
  roadPlan,
} from './roadProgress';
import { buildRoadSong } from './roadStyle';

const song = DEMO_SONGS[0].song;

const run = (streak: number, locked = false): RunState => ({
  streak,
  available: ['drums', 'bass', 'guitar'],
  isLocked: (stem) => locked && stem === 'bass',
});

const hit = (songTime: number, timingDelta = 0): EngineFeedbackEvent => ({
  type: 'hit',
  stem: 'guitar',
  lanes: [0],
  songTime,
  chord: false,
  timingDelta,
});

const miss = (songTime: number): EngineFeedbackEvent => ({
  type: 'miss',
  stem: 'guitar',
  lanes: [0],
  songTime,
  chord: false,
});

const hits = (count: number, delta = 0, from = 0) =>
  Array.from({ length: count }, (_, i) => hit(from + i * 0.25, delta));

function record(mastered: SongRecord['mastered'], plays = 1): SongRecord {
  return {
    chart: '',
    plays,
    bestScore: 1,
    bestAccuracy: 0.9,
    bestStreak: 10,
    bestLayers: 0,
    pace: [],
    mastered,
    stemAccuracy: {},
    recent: [],
    feats: [],
  };
}

test('the same song and history build the same road; history moves the set pieces on', () => {
  assert.deepEqual(buildRoadSong(song, null), buildRoadSong(song, null));
  assert.notEqual(
    buildRoadSong(song, record([], 1)).stems.drums.seed,
    buildRoadSong(song, record([], 2)).stems.drums.seed
  );
  assert.equal(buildRoadSong(song, record(['bass'])).stems.bass.gold, true);
  assert.equal(buildRoadSong(song, record(['bass'])).stems.drums.gold, false);
});

test('every demo stem can reach the top on clean play, but only late in the song', () => {
  for (const { song: demo } of DEMO_SONGS) {
    const plan = roadPlan(demo);
    for (const stem of SPATIAL_STEM_ORDER) {
      const presses = [...new Map(demo.stems[stem].map((n) => [n.chordId ?? n.id, n.spotTime])).values()];
      const times = presses.sort((a, b) => a - b);
      if (times.length === 0) continue;
      const road = new RoadProgress();
      road.reset(plan);
      let reached = Infinity;
      times.forEach((t, i) => {
        road.apply([{ ...hit(t), stem }]);
        if (road.read(run(i + 1), t).level === MAX_ROAD_LEVEL) reached = Math.min(reached, t);
      });
      const share = (reached - times[0]) / (demo.duration - times[0]);
      assert.ok(share > 0.65 && share <= 1, `${demo.title} ${stem}: ${share}`);
    }
  }
});

test('the goal follows the length of the audio, not the number of notes', () => {
  const make = (seconds: number, perSecond: number): HighwaySong => ({
    ...song,
    duration: seconds,
    stems: {
      drums: Array.from({ length: seconds * perSecond }, (_, i) => ({
        id: `n${i}`,
        stem: 'drums',
        spotTime: i / perSecond,
        lane: 0,
        type: 'tap',
        length: 0,
      })),
      bass: [],
      guitar: [],
      piano: [],
      other: [],
    },
  });
  const short = roadPlan(make(60, 2));
  const long = roadPlan(make(240, 2));
  const dense = roadPlan(make(240, 8));
  assert.ok(long.goal > short.goal * 2.5);
  assert.ok(Math.abs(dense.goal - long.goal) < 2);
  assert.ok(Math.abs(dense.worth.drums * 4 - long.worth.drums) < 0.02);
  assert.ok(long.goal / 240 > 0.6 && long.goal / 240 < 0.7);
});

test('the same playing grows the same road, different playing does not', () => {
  const grown = (lane: number, take = 0) => {
    const road = new RoadProgress();
    road.reset(roadPlan(song), take);
    road.apply(Array.from({ length: 60 }, (_, i) => ({ ...hit(i * 0.25), lanes: [i % 3 === 0 ? lane : 1] })));
    return road.read(run(60), 15).trail;
  };
  assert.deepEqual(grown(0), grown(0));
  assert.notDeepEqual(grown(0), grown(3));
  assert.notDeepEqual(grown(0), grown(0, 1));
});

test('growth has no top, stays bounded, and is cut back by misses', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(400));
  const before = road.read(run(400), 100).trail;
  assert.equal(before.length, TRAIL_LENGTH);
  road.apply(hits(400, 0, 100));
  const after = road.read(run(800), 200).trail;
  assert.ok(after[after.length - 1].gen > before[before.length - 1].gen);
  for (const c of after) {
    for (const v of [c.left, c.right, c.arch, c.order]) assert.ok(v >= 0 && v <= 1);
    assert.ok(c.depth >= 0 && c.depth <= 3 && c.spread >= 0.3 && c.spread <= 1.05);
  }
  road.apply(Array.from({ length: 6 }, (_, i) => miss(200 + i * 0.1)));
  const cut = road.read(run(0), 201).trail;
  assert.ok(cut[cut.length - 1].left < after[after.length - 1].left / 2);
});

test('levels are reached in order and each is announced once', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(80));
  const levels = road.takeImpacts().filter((i) => i.kind === 'level').map((i) => i.level);
  assert.deepEqual(levels, [1, 2, 3, 4]);
  assert.equal(road.takeImpacts().length, 0);
});

test('cleaner timing builds the road faster', () => {
  const level = (delta: number) => {
    const road = new RoadProgress();
    road.reset(60);
    road.apply(hits(30, delta));
    return road.read(run(0), 10).level;
  };
  assert.ok(level(0) > level(0.09));
});

test('one slip at the top is forgiven, a run of misses tears the road down', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(80));
  road.apply([miss(21)]);
  assert.equal(road.read(run(0), 21).level, MAX_ROAD_LEVEL);
  road.apply(Array.from({ length: 12 }, (_, i) => miss(22 + i)));
  assert.equal(road.read(run(0), 34).level, 0);
});

test('winning a level back is a smaller moment than the first time', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(8));
  road.takeImpacts();
  road.apply(Array.from({ length: 6 }, (_, i) => miss(4 + i)));
  road.apply(hits(12, 0, 12));
  const kinds = new Set(road.takeImpacts().filter((i) => i.level === 1).map((i) => i.kind));
  assert.deepEqual([...kinds], ['regain']);
});

test('streak milestones and new locks are impacts; unchanged signals are reused', () => {
  const road = new RoadProgress();
  road.reset(60);
  const first = road.read(run(24), 1);
  assert.equal(road.takeImpacts().length, 0);
  road.read(run(25, true), 1);
  assert.deepEqual(road.takeImpacts().map((i) => i.kind).sort(), ['lock', 'streak']);
  road.read(run(26, true), 1);
  assert.equal(road.takeImpacts().length, 0);
  assert.notEqual(first, IDLE_ROAD);
  const again = road.read(run(26, true), 1);
  assert.equal(road.read(run(26, true), 1), again);
});

test('top level always costs a real number of hits', () => {
  assert.equal(levelThreshold(MAX_ROAD_LEVEL, 60), 60);
});

test('set pieces come in a seeded shuffle with no back-to-back repeat', () => {
  const draw = (seed: number) => {
    const deck = new SpectacleDeck(seed);
    return Array.from({ length: 30 }, () => deck.next().kind);
  };
  assert.deepEqual(draw(7), draw(7));
  const order = draw(11);
  for (let i = 1; i < order.length; i++) assert.notEqual(order[i], order[i - 1]);
  assert.equal(new Set(order.slice(0, SPECTACLES.length)).size, SPECTACLES.length);
});

test('letting a sustain go never wears the road down', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(80));
  road.apply(
    Array.from({ length: 8 }, (_, i): EngineFeedbackEvent => ({
      type: 'hold_fail',
      stem: 'bass',
      lanes: [0],
      songTime: 30 + i,
      chord: false,
    }))
  );
  assert.equal(road.read(run(0), 40).level, MAX_ROAD_LEVEL);
});
