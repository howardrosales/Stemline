import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { commitDrillCleared, deleteRecord, loadRecords, saveRecord } from '../../storage/records';
import { mergeRun, recordFor, recordKey } from './records';
import { DEMO_SONGS } from '../demoSongs';
import { advancePlayback, createInitialState, handleLanePress, getEffectiveLane, switchStem } from '../engine';
import { RunReport, buildReport } from '../scoring/report';
import { JudgedTarget, RunScorer } from '../scoring/scorer';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import {
  DrillSpot,
  drillRange,
  drillSong,
  judgePass,
  markDrilled,
  mergeWeakSpots,
  savedSpots,
  sectionsFor,
  weakSpot,
} from './practice';

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};
beforeEach(() => store.clear());

/** Records a finished run, as the game does. */
const commitRun = (chart: HighwaySong, report: RunReport) =>
  saveRecord(recordKey(chart), mergeRun(chart, recordFor(loadRecords(), chart), report));


/** The demo songs are one section long: repeat one to get six. */
const demo = DEMO_SONGS[0].song;
const COPIES = 6;
const song: HighwaySong = {
  ...demo,
  id: 'long-song',
  duration: demo.duration * COPIES,
  downbeats: Array.from({ length: COPIES }, (_, k) => demo.downbeats.map((t) => t + k * demo.duration)).flat(),
  stems: Object.fromEntries(
    SPATIAL_STEM_ORDER.map((stem) => [
      stem,
      Array.from({ length: COPIES }, (_, k) =>
        demo.stems[stem].map((n) => ({
          ...n,
          id: `${n.id}_${k}`,
          spotTime: n.spotTime + k * demo.duration,
          ...(n.chordId ? { chordId: `${n.chordId}_${k}` } : {}),
        }))
      ).flat(),
    ])
  ) as HighwaySong['stems'],
};
const sections = sectionsFor(song);

const notesIn = (chart: HighwaySong, stem: StemId, i: number) => {
  const s = sectionsFor(chart)[i];
  return chart.stems[stem].filter((n) => n.spotTime >= s.start && n.spotTime < s.end);
};

/** Judged targets for one part of one section, the first `misses` of them missed. */
const played = (stem: StemId, i: number, misses: number, count = Infinity): JudgedTarget[] =>
  [...new Set(notesIn(song, stem, i).map((n) => n.spotTime))]
    .slice(0, count)
    .map((time, k) => ({ stem, time, hit: k >= misses }));

test('a drill loops one part only, from where that part starts', () => {
  assert.ok(sections.length >= 3);
  for (const section of sections) {
    for (const stem of SPATIAL_STEM_ORDER) {
      const notes = notesIn(song, stem, section.index);
      if (notes.length === 0) continue;
      const range = drillRange(song, section, stem);
      const loop = drillSong(song, range, stem);
      assert.equal(loop.stems[stem].length, notes.length, 'every note of the part, once');
      for (const other of SPATIAL_STEM_ORDER) if (other !== stem) assert.equal(loop.stems[other].length, 0);
      assert.ok(range.start >= section.start && range.end <= section.end);
      assert.ok(Math.min(...notes.map((n) => n.spotTime)) - range.start <= 0.5 + 1e-9, 'no dead lead-in');
      assert.deepEqual(drillRange(song, range, stem), range, 'tightening twice changes nothing');
      const state = createInitialState(loop, 4, 1.3);
      assert.deepEqual(state.availableStems, [stem]);
      assert.equal(state.activeStem, stem);
      const other = SPATIAL_STEM_ORDER.find((s) => s !== stem)!;
      assert.equal(switchStem(state, other).state.activeStem, stem, 'cannot switch away');
    }
  }
  assert.equal(song.stems.drums.length, demo.stems.drums.length * COPIES);
});

test('the worst spot is judged by miss rate, and one slip is not a spot', () => {
  assert.equal(weakSpot(song, played('drums', 0, 1)), null);
  const targets = [...played('drums', 1, 4), ...played('bass', 1, 3, 6)];
  const worst = weakSpot(song, targets)!;
  assert.equal(worst.stem, 'bass', '3 of 6 is worse than 4 of many');
  assert.equal(worst.misses, 3);
  assert.equal(worst.total, 6);
});

test('later runs update only what they really played', () => {
  const first = mergeWeakSpots(song, [], [...played('drums', 1, 8), ...played('bass', 2, 5)]);
  assert.deepEqual(first.map((s) => s.stem).sort(), ['bass', 'drums']);

  // Played only guitar this time: both spots stay.
  const second = mergeWeakSpots(song, first, played('guitar', 1, 0));
  assert.deepEqual(second, first);

  // A short clean visit does not clear a spot...
  assert.deepEqual(mergeWeakSpots(song, first, played('drums', 1, 0, 3)), first);
  // ...nor soften it.
  assert.deepEqual(mergeWeakSpots(song, first, played('drums', 1, 2, 30)), first);

  // Playing the whole part well clears it; badly updates it.
  const cleared = mergeWeakSpots(song, first, played('drums', 1, 0));
  assert.deepEqual(cleared.map((s) => s.stem), ['bass']);
  const better = mergeWeakSpots(song, first, played('drums', 1, 3));
  assert.equal(better.find((s) => s.stem === 'drums')!.missed, 3);
  assert.equal(better.length, 2, 'no duplicates');
});

test('at most three spots are shown, drilled ones last, and junk is ignored', () => {
  const saved = mergeWeakSpots(
    song,
    [],
    [...played('drums', 0, 6), ...played('drums', 1, 5), ...played('bass', 1, 4), ...played('bass', 2, 3)]
  );
  assert.equal(saved.length, 4);
  const shown = savedSpots(song, saved);
  assert.equal(shown.length, 3);
  const ticked = markDrilled(song, saved, shown[0])!;
  const after = savedSpots(song, ticked, 8);
  assert.equal(after[after.length - 1].drilled, true);
  assert.equal(markDrilled(song, ticked, shown[0]), null, 'already ticked');
  for (const junk of [undefined, null, 'x', [null], [{ stem: 'kazoo' }], [{ stem: 'drums', start: 9e9, end: 1e10, missed: 2, total: 3 }]]) {
    assert.deepEqual(savedSpots(song, junk), []);
  }
});

test('stray taps count against a drill pass', () => {
  assert.equal(judgePass(1, 10, 0, 0).cleared, true);
  assert.equal(judgePass(1, 10, 0, 5).cleared, false, 'mashing does not clear');
  assert.equal(judgePass(0.7, 10, 0, 10).rate, 0.6);
  assert.equal(judgePass(0.7, 0, 0, 10).share, null);
});

/** Plays a whole chart through the real engine, hitting only what `hit` allows. */
function playThrough(chart: HighwaySong, stem: StemId, hit: (time: number) => boolean) {
  let state = { ...createInitialState(chart, 4, 1.3), activeStem: stem, phase: 'playing' as const };
  const scorer = new RunScorer(chart, stem);
  // The engine's own copy: it may lay lanes out again for two thumbs.
  const notes = [...state.song.stems[stem]].sort((a, b) => a.spotTime - b.spotTime);
  for (const note of notes) {
    const before = advancePlayback(state, note.spotTime - 0.001);
    scorer.apply(before.events);
    state = before.state as typeof state;
    if (!hit(note.spotTime)) continue;
    const lane = getEffectiveLane(note.lane, 4, state.song.nativeLaneCount);
    const press = handleLanePress(state, lane, note.spotTime);
    scorer.apply(press.events);
    state = { ...(press.state as typeof state), pressedLanes: Array(4).fill(false) };
  }
  scorer.apply(advancePlayback(state, chart.duration + 1).events);
  scorer.finish(chart.duration);
  return buildReport(scorer);
}

test('finishing a song saves its weak spot; playing it cleanly clears it', () => {
  const bad = sections[2];
  const report = playThrough(song, 'drums', (t) => t < bad.start || t >= bad.end);
  commitRun(song, report);
  let spots = savedSpots(song, recordFor(loadRecords(), song)!.weak);
  assert.equal(spots.length, 1);
  assert.equal(spots[0].stem, 'drums');
  assert.equal(spots[0].section.index, 2);
  assert.equal(spots[0].misses, spots[0].total);

  const spot: DrillSpot = spots[0];
  const before = recordFor(loadRecords(), song)!;
  assert.equal(commitDrillCleared(song, spot), true);
  const after = recordFor(loadRecords(), song)!;
  assert.equal(after.weak![0].drilled, true);
  assert.deepEqual({ ...after, weak: 0 }, { ...before, weak: 0 }, 'a drill changes no score or count');

  commitRun(song, playThrough(song, 'drums', () => true));
  spots = savedSpots(song, recordFor(loadRecords(), song)!.weak);
  assert.equal(spots.length, 0);
  assert.deepEqual(recordFor(loadRecords(), song)!.weak, []);
});

test('tiers keep their own spots, old records still load, deleting removes them', () => {
  const encore: HighwaySong = { ...song, tier: 2 };
  store.set(
    'stemline-records-v1',
    JSON.stringify({
      [song.id]: {
        chart: SPATIAL_STEM_ORDER.map((s) => song.stems[s].length).join('.'),
        plays: 3, bestScore: 10, bestAccuracy: 0, bestStreak: 0, bestLayers: 0,
        pace: [], mastered: [], stemAccuracy: {}, recent: [10],
      },
    })
  );
  assert.equal(recordFor(loadRecords(), song)!.weak, undefined);
  assert.equal(commitDrillCleared(song, { section: sections[0], stem: 'drums' }), false);
  commitRun(encore, playThrough(encore, 'bass', () => false));
  assert.ok(recordFor(loadRecords(), encore)!.weak!.length > 0);
  assert.equal(recordFor(loadRecords(), song)!.weak, undefined);
  deleteRecord(song.id);
  assert.deepEqual(loadRecords(), {});
});
