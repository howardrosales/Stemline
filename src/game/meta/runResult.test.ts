import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PlayableSongBundle } from '../../model/bundle';
import {
  advancePlayback,
  createInitialState,
  finalizeSongEnd,
  handleLanePress,
  switchStem,
} from '../engine';
import { buildReport } from '../scoring/report';
import { RunScorer, SUSTAIN_POINTS_PER_SEC } from '../scoring/scorer';
import { seededChart } from '../tierFixture';
import { bundleArrangements } from '../tierEvents';
import { ChartNote, EngineFeedbackEvent, HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import { emptyCareer } from './career';
import { targetCount } from './grade';
import { recordKey } from './records';
import { FinishedRun, SavedProgress, workOutRun } from './runResult';

// No `window` is set up in this file: working a run out must not touch storage.

const chart = seededChart(7, 118, 4);
/** An imported song whose analysis heard more than was charted, so it has harder tiers. */
const bundle = {
  song: chart.song,
  audioBuffers: {},
  analysis: { bpm: chart.song.bpm, downbeats: chart.song.downbeats, events: chart.events },
} as unknown as PlayableSongBundle;

const busiest = [...SPATIAL_STEM_ORDER].sort(
  (a, b) => targetCount(chart.song.stems[b]) - targetCount(chart.song.stems[a])
)[0];

const nothingSaved = (): SavedProgress => ({ records: {}, bestMisses: {}, career: emptyCareer() });

/** Plays one part through the real engine, to the end of the song. */
function play(song: HighwaySong, stem: StemId, hits: boolean) {
  let state = switchStem(createInitialState(song, 4), stem).state;
  state = { ...state, phase: 'playing' };
  const scorer = new RunScorer(state.song, stem);
  const step = (result: { state: typeof state; events: EngineFeedbackEvent[] }) => {
    state = result.state;
    scorer.apply(result.events);
  };
  const notes: ChartNote[] = [...state.song.stems[stem]].sort((a, b) => a.spotTime - b.spotTime);
  for (const note of notes) {
    step(advancePlayback(state, note.spotTime));
    if (!hits || state.stems[stem].noteStatus[note.id] !== 'pending') continue;
    step(handleLanePress(state, note.lane, note.spotTime));
    // Lifting the finger is left to the engine: sustains run out on their own.
    state = { ...state, pressedLanes: state.pressedLanes.map(() => false) };
  }
  step(advancePlayback(state, song.duration));
  step(finalizeSongEnd(state));
  scorer.finish(song.duration);
  return { song: state.song, report: buildReport(scorer) };
}

const finished = (run: ReturnType<typeof play>, over: Partial<FinishedRun> = {}): FinishedRun => ({
  ...run,
  duration: run.song.duration,
  bundle,
  library: [bundle],
  tierPrefs: { chosen: {}, unlocked: {} },
  saved: nothingSaved(),
  today: '2026-03-10',
  now: 1_000,
  ...over,
});

test('a hold carried past the end is paid in full and counted as held', () => {
  const song: HighwaySong = {
    id: 'one-hold',
    title: 'One Hold',
    bpm: 120,
    duration: 4,
    beats: [0, 0.5, 1],
    downbeats: [0],
    sections: [{ start: 0, end: 4, label: 'verse' }],
    stems: {
      drums: [],
      bass: [{ id: 'b1', stem: 'bass', spotTime: 1, lane: 1, type: 'hold', length: 2 }],
      guitar: [],
      piano: [],
      other: [],
    },
  };
  let state = createInitialState(song, 4);
  state = { ...state, phase: 'playing' };
  const scorer = new RunScorer(state.song, 'bass');
  const press = handleLanePress(state, state.song.stems.bass[0].lane, 1);
  scorer.apply(press.events);
  const onHit = scorer.score;

  // The music ends at 2.0, with a second of the sustain still to come.
  const end = finalizeSongEnd(press.state, 2);
  scorer.apply(end.events);
  scorer.finish(2);
  const report = buildReport(scorer);
  const outcome = workOutRun(finished({ song: end.state.song, report }, { duration: 2 }));

  assert.equal(scorer.score - onHit, 2 * SUSTAIN_POINTS_PER_SEC);
  assert.equal(scorer.stems.bass.sustainsHeld, 1);
  assert.equal(scorer.stems.bass.drops, 0);
  assert.equal(outcome.record?.value.bestScore, scorer.score);
});

test('a run with no hits changes nothing that is saved', () => {
  const run = play(chart.song, busiest, false);
  assert.equal(run.report.totalHits, 0);
  assert.ok(run.report.totalMissed > 0);

  const outcome = workOutRun(finished(run));
  assert.equal(outcome.record, null);
  assert.equal(outcome.bestMisses, null, 'no "fewest misses" from a run that was not played');
  assert.equal(outcome.career, null);
  assert.equal(outcome.unlockedPrefs, null);
  assert.equal(outcome.result.record, null);
  assert.equal(outcome.result.previous, null);
  assert.equal(outcome.result.meta?.ratingGain, 0);
  assert.equal(outcome.result.meta?.gain.xp, 0);
  assert.equal(outcome.result.meta?.tier.opened, null);

  // An earlier record is shown, and left alone.
  const first = workOutRun(finished(play(chart.song, busiest, true))).record!;
  const saved = { ...nothingSaved(), records: { [first.key]: first.value } };
  const after = workOutRun(finished(run, { saved }));
  assert.equal(after.record, null);
  assert.equal(after.result.record, first.value);
  assert.equal(after.result.previous, first.value);
});

test('a clean full run records it, pays XP and unlocks the next tier once', () => {
  assert.ok(bundleArrangements(bundle).available.includes(2), 'the fixture has an Encore tier');
  const run = play(chart.song, busiest, true);
  assert.equal(run.report.totalMissed, 0);

  const input = finished(run);
  const before = structuredClone({ saved: input.saved, tierPrefs: input.tierPrefs });
  const outcome = workOutRun(input);
  const id = chart.song.id;

  assert.equal(outcome.result.meta?.tier.opened, 2);
  assert.equal(outcome.result.meta?.tier.locked, null);
  assert.equal(outcome.unlockedPrefs?.unlocked[id], 2);
  assert.equal(outcome.record?.key, recordKey(run.song));
  assert.equal(outcome.record?.value.plays, 1);
  assert.equal(outcome.record?.value.last?.at, 1_000);
  assert.ok(outcome.result.meta!.ratingGain > 0);
  assert.equal(outcome.career?.xp, outcome.result.meta?.gain.xp);
  assert.deepEqual(outcome.bestMisses, {
    key: recordKey(run.song),
    best: 0,
    previousBest: null,
    isNewBest: true,
  });
  assert.deepEqual({ saved: input.saved, tierPrefs: input.tierPrefs }, before, 'inputs untouched');

  const again = workOutRun(finished(run, { tierPrefs: outcome.unlockedPrefs! }));
  assert.equal(again.result.meta?.tier.opened, null);
  assert.equal(again.unlockedPrefs, null);
});

test('a run too weak to unlock says which tier is still closed', () => {
  const outcome = workOutRun(finished(play(chart.song, busiest, false)));
  assert.equal(outcome.result.meta?.tier.locked, 2);
});
