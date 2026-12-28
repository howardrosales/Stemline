import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SongRecord } from '../../audio/runRecords';
import { DEMO_SONGS } from '../demoSongs';
import { EngineFeedbackEvent } from '../types';
import { SPECTACLES, SpectacleDeck } from './roadEvents';
import {
  IDLE_ROAD,
  MAX_ROAD_LEVEL,
  RoadProgress,
  RunState,
  levelThreshold,
  roadGoal,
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

test('every demo song can reach the top level with clean play', () => {
  for (const { song: demo } of DEMO_SONGS) {
    const road = new RoadProgress();
    road.reset(roadGoal(demo));
    const notes = Math.max(...Object.values(demo.stems).map((n) => n.length));
    road.apply(hits(notes));
    assert.equal(road.read(run(notes), notes).level, MAX_ROAD_LEVEL, demo.title);
  }
});

test('levels are reached in order and each is announced once', () => {
  const road = new RoadProgress();
  road.reset(60);
  road.apply(hits(60));
  const levels = road.takeImpacts().filter((i) => i.kind === 'level').map((i) => i.level);
  assert.deepEqual(levels, [1, 2, 3, 4]);
  assert.equal(road.takeImpacts().length, 0);
});

test('cleaner timing builds the road faster', () => {
  const level = (delta: number) => {
    const road = new RoadProgress();
    road.reset(60);
    road.apply(hits(22, delta));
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
  road.apply(hits(12));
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
  assert.ok(levelThreshold(MAX_ROAD_LEVEL, 60) >= 45);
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

test('switching away mid-sustain ends the streak but keeps the road', () => {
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
      bySwitch: true,
    }))
  );
  assert.equal(road.read(run(0), 40).level, MAX_ROAD_LEVEL);
});
