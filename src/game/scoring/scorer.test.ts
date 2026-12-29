import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advancePlayback,
  createInitialState,
  handleLanePress,
  handleLaneRelease,
  switchStem,
} from '../engine';
import { EngineState, HighwaySong, StemId, ChartNote } from '../types';
import { accuracyOf, buildReport } from './report';
import { judge, RunScorer } from './scorer';

function notes(stem: StemId, times: number[]): ChartNote[] {
  return times.map((t, i) => ({ id: `${stem}${i}`, stem, spotTime: t, lane: 0, type: 'tap', length: 0 }));
}

function song(): HighwaySong {
  const times = Array.from({ length: 40 }, (_, i) => 1 + i * 0.5);
  return {
    id: 's',
    title: 'S',
    bpm: 120,
    duration: 60,
    nativeLaneCount: 4,
    beats: times,
    downbeats: times.filter((_, i) => i % 4 === 0),
    sections: [],
    stems: {
      drums: notes('drums', times),
      bass: notes('bass', times),
      guitar: notes('guitar', times),
      piano: [],
      other: [],
    },
  };
}

function start(): { state: EngineState; scorer: RunScorer } {
  const state: EngineState = { ...createInitialState(song(), 4), phase: 'playing' };
  return { state, scorer: new RunScorer(state.song, state.activeStem) };
}

/** Plays the active stem's notes between two times with a fixed tap offset. */
function play(state: EngineState, scorer: RunScorer, from: number, to: number, offset = 0): EngineState {
  for (const note of state.song.stems[state.activeStem]) {
    if (note.spotTime < from || note.spotTime >= to) continue;
    const t = note.spotTime + offset;
    const adv = advancePlayback(state, t);
    scorer.apply(adv.events);
    const press = handleLanePress(adv.state, 0, t);
    scorer.apply(press.events);
    state = press.state;
  }
  return state;
}

test('judgement grades sit inside the unchanged hit window', () => {
  assert.equal(judge(0.01), 'pocket');
  assert.equal(judge(-0.05), 'tight');
  assert.equal(judge(-0.09), 'early');
  assert.equal(judge(0.09), 'late');
});

test('a filled meter locks a stem, which raises the multiplier until it expires', () => {
  const run = start();
  run.state = play(run.state, run.scorer, 0, 5);
  const stem = run.state.activeStem;
  assert.equal(run.scorer.need[stem], 4);
  assert.equal(run.scorer.isLocked(stem, 4.5), true);
  assert.equal(run.scorer.layers(4.5), 1);
  assert.equal(run.scorer.multiplier(4.5), 2);
  assert.equal(run.scorer.isLocked(stem, 4.5 + run.scorer.lockSec), false);
});

test('a miss drops the streak and that stem lock', () => {
  const run = start();
  run.state = play(run.state, run.scorer, 0, 5);
  const stem = run.state.activeStem;
  const adv = advancePlayback(run.state, 5.3);
  run.scorer.apply(adv.events);
  assert.equal(run.scorer.streak, 0);
  assert.equal(run.scorer.isLocked(stem, 5.3), false);
  assert.equal(run.scorer.stems[stem].misses, 1);
});

test('switching never charges misses for notes that had already gone by', () => {
  const run = start();
  run.state = play(run.state, run.scorer, 0, 5);
  const moved = switchStem(advancePlayback(run.state, 4.75).state, 'bass');
  run.scorer.apply(moved.events);
  const adv = advancePlayback(moved.state, 4.8);
  run.scorer.apply(adv.events);
  assert.ok(adv.events.length > 0);
  assert.ok(adv.events.every((e) => e.stale));
  assert.equal(adv.state.stems.bass.ducked, false);
  assert.equal(run.scorer.stems.bass.misses, 0);
  assert.ok(run.scorer.streak > 0);
});

test('a note inside the switch grace is free to miss but still scores if hit', () => {
  const run = start();
  run.state = play(run.state, run.scorer, 0, 3);
  const moved = switchStem(advancePlayback(run.state, 2.9).state, 'bass');
  run.scorer.apply(moved.events);
  const hit = handleLanePress(advancePlayback(moved.state, 3.0).state, 0, 3.0);
  assert.equal(hit.events[0].type, 'hit');
  const skipped = advancePlayback(moved.state, 3.2);
  assert.ok(skipped.events.filter((e) => e.noteTime === 3).every((e) => e.stale));
});

test('timing offset shifts judging without moving the chart', () => {
  const late = start();
  late.state = play(late.state, late.scorer, 0, 5, 0.09);
  assert.equal(late.scorer.stems[late.state.activeStem].late, 8);

  const fixed = start();
  fixed.state = play({ ...fixed.state, inputOffsetSec: 0.09 }, fixed.scorer, 0, 5, 0.09);
  assert.equal(fixed.scorer.stems[fixed.state.activeStem].pocket, 8);
  assert.ok(fixed.scorer.score > late.scorer.score);
});

test('locking every stem is a full band, and the report describes each part', () => {
  const run = start();
  let { state } = run;
  let from = 0;
  for (const stem of ['drums', 'bass', 'guitar'] as const) {
    const moved = switchStem(advancePlayback(state, from).state, stem);
    run.scorer.apply(moved.events);
    state = play(moved.state, run.scorer, from + 0.3, from + 3.3);
    from += 3.5;
  }
  assert.equal(run.scorer.isFullBand(from), true);
  assert.equal(run.scorer.multiplier(from) >= 3 + 2 + 1, true);
  run.scorer.finish(60);

  const report = buildReport(run.scorer);
  assert.equal(report.fullBands, 1);
  assert.equal(report.identity.title, 'Bandleader');
  assert.equal(report.stems.length, 3);
  assert.ok(report.feats.some((f) => f.name === 'Full Band'));
  assert.equal(report.score, report.stems.reduce((a, s) => a + s.tally.points, 0));
  assert.equal(Math.round(report.route.reduce((a, r) => a + r.end - r.start, 0)), 60);
});

test('accuracy is weighted by grade and counts misses', () => {
  assert.equal(accuracyOf({ pocket: 0, tight: 0, early: 0, late: 0, misses: 0, drops: 0 }), null);
  assert.equal(accuracyOf({ pocket: 1, tight: 0, early: 0, late: 0, misses: 1, drops: 0 }), 0.5);
});

test('leaving a stem mid-sustain counts a drop but keeps the streak and lock', () => {
  const s = song();
  s.stems.drums.push({ id: 'h', stem: 'drums', spotTime: 6, lane: 1, type: 'hold', length: 4 });
  s.stems.drums = s.stems.drums.filter((n) => n.id === 'h' || n.spotTime < 5);
  const state: EngineState = { ...createInitialState(s, 4), phase: 'playing', activeStem: 'drums' };
  const scorer = new RunScorer(s, 'drums');
  let next = play(state, scorer, 0, 5);
  const held = handleLanePress(advancePlayback(next, 6).state, 1, 6);
  scorer.apply(held.events);
  next = held.state;
  const moved = switchStem(next, 'bass');
  const streak = scorer.streak;
  scorer.apply(moved.events);
  assert.equal(scorer.streak, streak);
  assert.equal(scorer.stems.drums.drops, 1);
  assert.equal(scorer.isLocked('drums', 7), true);
});

function holdSong(): HighwaySong {
  const s = song();
  s.stems.drums = [{ id: 'h', stem: 'drums', spotTime: 2, lane: 1, type: 'hold', length: 2 }];
  return s;
}

function startHold() {
  const s = holdSong();
  const scorer = new RunScorer(s, 'drums');
  const base: EngineState = { ...createInitialState(s, 4), phase: 'playing', activeStem: 'drums' };
  const started = handleLanePress(base, 1, 2);
  scorer.apply(started.events);
  return { scorer, state: started.state, start: scorer.score };
}

test('sustain points tick up while held and frame-by-frame pay adds up exactly', () => {
  const { scorer, state, start } = startHold();
  let now = state;
  for (let t = 2; t < 4.05; t += 1 / 60) {
    const step = advancePlayback(now, t);
    now = step.state;
    scorer.apply(step.events);
    scorer.sustain('drums', now.stems.drums.activeHolds, t);
    if (Math.abs(t - 3) < 0.009) assert.equal(scorer.score - start, 60);
  }
  assert.equal(scorer.score - start, 120);
  assert.equal(scorer.stems.drums.sustainsHeld, 1);
});

test('letting go early keeps the points earned and the streak', () => {
  const { scorer, state, start } = startHold();
  scorer.sustain('drums', state.stems.drums.activeHolds, 2.5);
  const released = handleLaneRelease(state, 1, 3);
  scorer.apply(released.events);
  assert.equal(scorer.score - start, 60);
  assert.equal(scorer.streak, 1);
  assert.equal(scorer.stems.drums.drops, 1);
  assert.equal(released.state.stems.drums.ducked, true);
  assert.equal(buildReport(scorer).totalMissed, 0);
  assert.equal(buildReport(scorer).accuracy, 1);
});

test('lifting at the tail pays the same as holding through', () => {
  const lifted = startHold();
  lifted.scorer.apply(handleLaneRelease(lifted.state, 1, 3.9).events);
  const held = startHold();
  held.scorer.apply(advancePlayback(held.state, 4.01).events);
  assert.equal(lifted.scorer.score, held.scorer.score);
  assert.equal(lifted.scorer.score - lifted.start, 120);
});
