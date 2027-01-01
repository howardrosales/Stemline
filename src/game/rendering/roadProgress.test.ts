import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SongRecord } from '../../model/records';
import { DEMO_SONGS } from '../demoSongs';
import { EngineFeedbackEvent, HighwaySong, SPATIAL_STEM_ORDER } from '../types';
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
  timingDelta,
});

const miss = (songTime: number): EngineFeedbackEvent => ({
  type: 'miss',
  stem: 'guitar',
  lanes: [0],
  songTime,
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

test('the same song builds the same room; mastered parts wear gold', () => {
  assert.deepEqual(buildRoadSong(song, null), buildRoadSong(song, null));
  assert.equal(buildRoadSong(song, record([], 1)).mood, buildRoadSong(song, record([], 9)).mood);
  assert.equal(buildRoadSong(song, record(['bass'])).gold.bass, true);
  assert.equal(buildRoadSong(song, record(['bass'])).gold.drums, false);
});

test('every demo stem can reach the top on clean play, but only late in the song', () => {
  for (const { song: demo } of DEMO_SONGS) {
    const plan = roadPlan(demo);
    for (const stem of SPATIAL_STEM_ORDER) {
      const presses = demo.stems[stem].map((n) => n.spotTime);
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
    }))
  );
  assert.equal(road.read(run(0), 40).level, MAX_ROAD_LEVEL);
});
