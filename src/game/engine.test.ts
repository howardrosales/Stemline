import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advancePlayback,
  countIndependentGroupsAtTime,
  clearAllPressedLanes,
  computeSongSummary,
  createInitialState,
  enforceMobileGroupLimit,
  finalizeSongEnd,
  getAvailableStems,
  getEffectiveLane,
  getSpawnStem,
  handleLanePress,
  handleLaneRelease,
  hasVisibleNotesForCountdown,
  projectTimeToDepth,
  setLaneCount,
  shouldStartWithCountdown,
  switchStem,
  getStartLeadInSec,
  START_RUNWAY_SEC,
} from './engine';
import { DEMO_SONGS } from './demoSongs';
import {
  ChartNote,
  EngineState,
  HIT_WINDOW_EARLY,
  HIT_WINDOW_LATE,
  HOLD_TAIL_GRACE,
  HighwaySong,
  LANE_KEYS_4,
  LANE_KEYS_5,
  SPATIAL_STEM_ORDER,
} from './types';

function makeFixtureSong(): HighwaySong {
  return {
    id: 'test-song',
    title: 'Test Track',
    bpm: 120,
    duration: 8,
    beats: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
    downbeats: [0, 2],
    sections: [
      { start: 0, end: 4, label: 'verse' },
      { start: 4, end: 8, label: 'chorus' },
    ],
    stems: {
      drums: [
        { id: 'd1', stem: 'drums', spotTime: 1.0, lane: 0, type: 'tap', length: 0 },
        { id: 'd2', stem: 'drums', spotTime: 1.5, lane: 2, type: 'tap', length: 0 },
        { id: 'd3', stem: 'drums', spotTime: 2.0, lane: 4, type: 'tap', length: 0 },
      ],
      bass: [
        { id: 'b1', stem: 'bass', spotTime: 1.0, lane: 1, type: 'hold', length: 1.0 },
        { id: 'b2', stem: 'bass', spotTime: 2.5, lane: 0, type: 'tap', length: 0 },
      ],
      guitar: [
        { id: 'g1', stem: 'guitar', spotTime: 1.0, lane: 1, type: 'tap', length: 0, chordId: 'c1' },
        { id: 'g2', stem: 'guitar', spotTime: 1.0, lane: 3, type: 'tap', length: 0, chordId: 'c1' },
        { id: 'g3', stem: 'guitar', spotTime: 2.0, lane: 2, type: 'hold', length: 0.8, chordId: 'c2' },
        { id: 'g4', stem: 'guitar', spotTime: 2.0, lane: 4, type: 'hold', length: 0.8, chordId: 'c2' },
      ],
      piano: [],
      other: [],
    },
  };
}

test('presence rule only includes stems with notes and spawns on busiest stem in first section', () => {
  const song = makeFixtureSong();
  assert.deepEqual(getAvailableStems(song), ['drums', 'bass', 'guitar']);
  assert.equal(getSpawnStem(song), 'guitar');
});

test('a tap with no note is a bad strum that cuts the part but counts no miss', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;

  const { state: next, events } = handleLanePress(state, 3, 1.0);
  assert.equal(events[0].type, 'empty_tap');
  assert.equal(events[0].overstrum, true);
  assert.equal(next.stems.drums.ducked, true);
  assert.equal(computeSongSummary(next).totalMissed, 0);
});

test('missing a note ducks the active stem and hitting the next note restores it', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;

  // Miss d1 (at 1.0s)
  const missed = advancePlayback(state, 1.25);
  assert.equal(missed.state.stems.drums.noteStatus.d1, 'missed');
  assert.equal(missed.state.stems.drums.ducked, true);
  assert.equal(missed.events[0].type, 'miss');

  // Hit d2 (at 1.5s) -> restores stem
  const restored = handleLanePress(missed.state, 2, 1.51);
  assert.equal(restored.state.stems.drums.noteStatus.d2, 'hit');
  assert.equal(restored.state.stems.drums.ducked, false);
  assert.equal(restored.events[0].type, 'hit');
});

test('only the part being played can be cut; a part you leave rejoins the mix', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;
  state = advancePlayback(state, 1.25).state;
  assert.equal(state.stems.drums.ducked, true);

  state = switchStem(state, 'guitar').state;
  assert.equal(state.stems.drums.ducked, false);

  // c1 expired before the switch: still counted missed, but the guitar is not cut.
  state = advancePlayback(state, 1.3).state;
  assert.equal(state.stems.guitar.noteStatus.g1, 'missed');
  assert.equal(state.stems.guitar.ducked, false);

  // c2 is missed while playing guitar, so it is cut.
  state = advancePlayback(state, 2.2).state;
  assert.equal(state.stems.guitar.ducked, true);
});

test('extra fingers and taps during a sustain are not bad strums', () => {
  const song = makeFixtureSong();
  const start: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };

  const chord = handleLanePress(start, 1, 1.0);
  const second = handleLanePress(chord.state, 3, 1.02);
  assert.equal(second.events[0].overstrum, false);
  assert.equal(second.state.stems.guitar.ducked, false);

  const holding = handleLanePress(switchStem(start, 'bass').state, 1, 1.0);
  const stray = handleLanePress(holding.state, 3, 1.3);
  assert.equal(stray.events[0].overstrum, false);

  const countdown = handleLanePress(start, 0, -1);
  assert.equal(countdown.events[0].overstrum, false);
});

test('chord triggers entire group when pressing any member lane', () => {
  const song = makeFixtureSong();
  let state = { ...createInitialState(song, 5, 1.0), phase: 'playing' as const };
  // activeStem spawns on guitar
  const { state: next, events } = handleLanePress(state, 3, 1.01);
  assert.equal(events[0].type, 'hit');
  assert.equal(events[0].chord, true);
  assert.equal(next.stems.guitar.noteStatus.g1, 'hit');
  assert.equal(next.stems.guitar.noteStatus.g2, 'hit');
});

test('holds complete when held through tail and fail + duck when released early', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'bass').state;

  // Start hold b1 (1.0 -> 2.0)
  const started = handleLanePress(state, 1, 1.0);
  assert.equal(started.state.stems.bass.noteStatus.b1, 'holding');
  assert.equal(started.state.stems.bass.activeHolds.length, 1);

  // Release early at 1.4 -> miss & duck
  const early = handleLaneRelease(started.state, 1, 1.4);
  assert.equal(early.state.stems.bass.noteStatus.b1, 'missed');
  assert.equal(early.state.stems.bass.ducked, true);
  assert.equal(early.events[0].type, 'hold_fail');

  // Re-test holding past end is harmless and completes
  const started2 = handleLanePress(state, 1, 1.0);
  const completed = advancePlayback(started2.state, 2.05);
  assert.equal(completed.state.stems.bass.noteStatus.b1, 'hit');
  assert.equal(completed.state.stems.bass.activeHolds.length, 0);
  const afterRelease = handleLaneRelease(completed.state, 1, 2.5);
  assert.equal(afterRelease.state.stems.bass.ducked, false);
});

test('switching stem mid-hold fails the hold but the part left behind keeps playing', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'bass').state;

  const started = handleLanePress(state, 1, 1.0);
  const switched = switchStem(started.state, 'drums');

  assert.equal(switched.state.activeStem, 'drums');
  assert.equal(switched.state.stems.bass.noteStatus.b1, 'missed');
  assert.equal(switched.state.stems.bass.ducked, false);
  assert.equal(switched.state.stems.bass.activeHolds.length, 0);
  assert.equal(switched.state.stems.drums.ducked, false);
});

test('cannot switch to an absent stem chip', () => {
  const song = makeFixtureSong();
  const state = { ...createInitialState(song, 5, 1.0), phase: 'playing' as const };
  const result = switchStem(state, 'piano');
  assert.equal(result.state.activeStem, state.activeStem);
  assert.equal(result.events.length, 0);
});

test('4-lane remap clamps cleanly and stays ordered left-to-right', () => {
  assert.equal(getEffectiveLane(0, 4), 0);
  assert.equal(getEffectiveLane(1, 4), 1);
  assert.equal(getEffectiveLane(2, 4), 1);
  assert.equal(getEffectiveLane(3, 4), 2);
  assert.equal(getEffectiveLane(4, 4), 3);

  const song = makeFixtureSong();
  const state = setLaneCount(createInitialState(song, 5, 1.0), 4);
  assert.equal(state.laneCount, 4);
  assert.equal(state.pressedLanes.length, 4);
});

test('perspective projection is true 1/Z pinhole, smooth at depth 1, and monotonic past camera', () => {
  const q = 3.5;
  const far = projectTimeToDepth(2.5, 1.0, 2.0, q);
  const mid = projectTimeToDepth(2.0, 1.0, 2.0, q);
  const line = projectTimeToDepth(1.0, 1.0, 2.0, q);
  const past = projectTimeToDepth(0.85, 1.0, 2.0, q);
  const farPast = projectTimeToDepth(-1.5, 1.0, 2.0, q);

  assert.ok(far < mid);
  assert.ok(mid < line);
  assert.equal(line, 1);
  assert.ok(past > line);
  assert.ok(farPast > past, 'passed notes must never wrap back onto positive screen space');

  // Verify C1 smoothness across the judgment line (zero piecewise velocity kink at depth=1)
  const eps = 1e-4;
  const slopeBefore = (line - projectTimeToDepth(1.0 + eps, 1.0, 2.0, q)) / eps;
  const slopeAfter = (projectTimeToDepth(1.0 - eps, 1.0, 2.0, q) - line) / eps;
  assert.ok(Math.abs(slopeBefore - slopeAfter) < 0.01, `velocity kink at judgment line: ${slopeBefore} vs ${slopeAfter}`);
});

test('timing window is tightened to 75% (~101ms early/late, 120ms tail lift-off)', () => {
  assert.equal(HIT_WINDOW_EARLY, 0.101);
  assert.equal(HIT_WINDOW_LATE, 0.101);
  assert.equal(HOLD_TAIL_GRACE, 0.12);

  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;

  // 120ms early used to hit under 135ms; now it is an empty tap
  const tooEarly = handleLanePress(state, 0, 1.0 - 0.12);
  assert.equal(tooEarly.events[0].type, 'empty_tap');
  assert.equal(tooEarly.state.stems.drums.noteStatus.d1, 'pending');

  // 80ms late still hits cleanly
  const validLate = handleLanePress(state, 0, 1.0 + 0.08);
  assert.equal(validLate.events[0].type, 'hit');
  assert.equal(validLate.state.stems.drums.noteStatus.d1, 'hit');
});

test('enforceMobileGroupLimit strips chordId on 2-note onsets and only groups 3+ simultaneous notes', () => {
  const twoNotes: ChartNote[] = [
    { id: 'a', stem: 'guitar', spotTime: 1.0, lane: 1, type: 'tap', length: 0, chordId: 'c1' },
    { id: 'b', stem: 'guitar', spotTime: 1.0, lane: 3, type: 'tap', length: 0, chordId: 'c1' },
  ];
  const ungrouped = enforceMobileGroupLimit(twoNotes, 2);
  assert.equal(ungrouped[0].chordId, undefined);
  assert.equal(ungrouped[1].chordId, undefined);
  assert.equal(countIndependentGroupsAtTime(ungrouped, 1.0), 2);

  const threeNotes: ChartNote[] = [
    { id: 'n0', stem: 'drums', spotTime: 2.0, lane: 0, type: 'tap', length: 0 },
    { id: 'n2', stem: 'drums', spotTime: 2.0, lane: 2, type: 'tap', length: 0 },
    { id: 'n3', stem: 'drums', spotTime: 2.0, lane: 3, type: 'tap', length: 0 },
  ];
  const grouped = enforceMobileGroupLimit(threeNotes, 2);
  assert.equal(countIndependentGroupsAtTime(grouped, 2.0), 2);
  // Lane 0 remains independent; adjacent lanes 2 & 3 share one chordId
  const n0 = grouped.find((n) => n.id === 'n0')!;
  const n2 = grouped.find((n) => n.id === 'n2')!;
  const n3 = grouped.find((n) => n.id === 'n3')!;
  assert.equal(n0.chordId, undefined);
  assert.ok(n2.chordId);
  assert.equal(n2.chordId, n3.chordId);
});

test('demo songs keep <= 2 independent touch groups and only group onsets with 3+ notes', () => {
  for (const bundle of DEMO_SONGS) {
    for (const stem of SPATIAL_STEM_ORDER) {
      const notes = bundle.song.stems[stem];
      for (const n of notes) {
        const atTime = notes.filter((m) => Math.abs(m.spotTime - n.spotTime) <= 0.005);
        const groups = countIndependentGroupsAtTime(notes, n.spotTime);
        assert.ok(
          groups <= 2,
          `${bundle.song.id}/${stem} at ${n.spotTime.toFixed(3)}s has ${groups} independent simultaneous groups`
        );
        if (atTime.length <= 2) {
          assert.equal(
            n.chordId,
            undefined,
            `${bundle.song.id}/${stem} at ${n.spotTime.toFixed(3)}s should not have chordId for only ${atTime.length} notes`
          );
        }
        // Also ensure no two simultaneous notes collapse onto the same lane in 4-lane mode
        const effLanes = atTime.map((m) => getEffectiveLane(m.lane, 4));
        assert.equal(
          new Set(effLanes).size,
          effLanes.length,
          `${bundle.song.id}/${stem} at ${n.spotTime.toFixed(3)}s has colliding lanes in 4-lane mode`
        );
      }
    }
  }
});

test('default highway state uses 4 lanes, 0.8 scroll speed, and osu!mania key labels', () => {
  const s = createInitialState(makeFixtureSong());
  assert.equal(s.laneCount, 4);
  assert.equal(s.scrollSpeed, 0.8);
  assert.equal(s.pressedLanes.length, 4);
  assert.deepEqual([...LANE_KEYS_4], ['D', 'F', 'J', 'K']);
  assert.deepEqual([...LANE_KEYS_5], ['D', 'F', 'SPC', 'J', 'K']);
});

test('shouldStartWithCountdown triggers only when notes are visible at t=0 on active stem', () => {
  const immediateSong = makeFixtureSong();
  // Active stem is guitar, first note at 1.0s -> visible within 2.375s lookahead at 0.8x
  assert.equal(shouldStartWithCountdown(immediateSong, 'guitar', 0.8), true);

  // If first note is well past horizon (e.g. 5.0s > 2.375s lookahead), no countdown needed
  const delayedSong: HighwaySong = {
    ...immediateSong,
    stems: {
      ...immediateSong.stems,
      guitar: [
        { id: 'late1', stem: 'guitar', spotTime: 5.0, lane: 1, type: 'tap', length: 0 },
      ],
    },
  };
  assert.equal(shouldStartWithCountdown(delayedSong, 'guitar', 0.8), false);
  // Empty stem -> no countdown
  assert.equal(shouldStartWithCountdown(delayedSong, 'piano', 0.8), false);
});

test('hasVisibleNotesForCountdown checks pending and active notes at resume time', () => {
  const song: HighwaySong = {
    ...makeFixtureSong(),
    stems: {
      drums: [],
      bass: [],
      guitar: [
        { id: 'hit1', stem: 'guitar', spotTime: 1.0, lane: 0, type: 'tap', length: 0 },
        { id: 'pending1', stem: 'guitar', spotTime: 2.0, lane: 1, type: 'tap', length: 0 },
        { id: 'far1', stem: 'guitar', spotTime: 10.0, lane: 2, type: 'tap', length: 0 },
      ],
      piano: [],
      other: [],
    },
  };

  // At t=1.2s with hit1 already hit and pending1 upcoming at 2.0s -> visible -> true
  assert.equal(
    hasVisibleNotesForCountdown(song, 'guitar', 1.2, 0.8, {
      hit1: 'hit',
      pending1: 'pending',
      far1: 'pending',
    }),
    true
  );

  // At t=3.5s, pending1 is past and far1 at 10.0s is beyond 2.375s lookahead -> false
  assert.equal(
    hasVisibleNotesForCountdown(song, 'guitar', 3.5, 0.8, {
      hit1: 'hit',
      pending1: 'hit',
      far1: 'pending',
    }),
    false
  );

  // If the only note in view was already hit/missed -> false
  assert.equal(
    hasVisibleNotesForCountdown(song, 'guitar', 1.2, 0.8, {
      hit1: 'hit',
      pending1: 'hit',
      far1: 'pending',
    }),
    false
  );
});

test('finalizeSongEnd completes active holds and computeSongSummary reports misses per present stem', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 4, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;
  // Advance past d1 (1.0s) so drums records 1 miss
  state = advancePlayback(state, 1.5).state;

  // Switch to bass (present stem) and start holding b1 (1.0 -> 2.0) right through song end
  state = switchStem(state, 'bass').state;
  state = handleLanePress(state, 1, 1.0).state;

  const ended = finalizeSongEnd(state).state;
  assert.equal(ended.phase, 'ended');
  assert.equal(ended.songTime, song.duration);
  assert.equal(ended.stems.bass.noteStatus.b1, 'hit');
  assert.equal(ended.stems.bass.activeHolds.length, 0);

  const summary = computeSongSummary(ended);
  assert.deepEqual(
    summary.stems.map((s) => s.stem),
    state.availableStems
  );
  const drumRow = summary.stems.find((s) => s.stem === 'drums');
  const bassRow = summary.stems.find((s) => s.stem === 'bass');
  assert.equal(drumRow?.missed, 1);
  assert.equal(bassRow?.missed, 0);
  assert.equal(summary.totalMissed, 1);
});

test('events emit signed timingDelta and exact changedNotes deltas for O(1) renderer sync', () => {
  const song = makeFixtureSong();
  let state: EngineState = { ...createInitialState(song, 4, 1.0), phase: 'playing' };
  state = switchStem(state, 'drums').state;

  // Early hit on d1 (spotTime 1.0, pressed at 0.94 -> delta ~ -0.06)
  const hitRes = handleLanePress(state, 0, 0.94);
  assert.equal(hitRes.events.length, 1);
  assert.equal(hitRes.events[0].type, 'hit');
  assert.ok(Math.abs((hitRes.events[0].timingDelta ?? 0) - -0.06) < 0.001);
  assert.deepEqual(hitRes.events[0].changedNotes, [{ id: 'd1', status: 'hit' }]);

  // Late miss on d2 (spotTime 2.0, advance past late window)
  const missRes = advancePlayback(hitRes.state, 2.2);
  const missEv = missRes.events.find((e) => e.type === 'miss');
  assert.ok(missEv);
  assert.ok((missEv!.timingDelta ?? 0) > 0.1);
  assert.ok(missEv!.changedNotes && missEv!.changedNotes.length > 0);
});



test('one hit restores a cut part, and a rest alone does not', () => {
  const song = makeFixtureSong();
  Object.assign(song.stems, {
    drums: [1, 2, 6].map((t, i) => ({
      id: `r${i}`, stem: 'drums' as const, spotTime: t, lane: 0, type: 'tap' as const, length: 0,
    })),
  });
  let state: ReturnType<typeof createInitialState> = { ...createInitialState(song, 4), phase: 'playing', activeStem: 'drums' };
  state = advancePlayback(state, 1.3).state;
  assert.equal(state.stems.drums.ducked, true);
  state = handleLanePress(state, 0, 2).state;
  assert.equal(state.stems.drums.ducked, false);
  state = advancePlayback(state, 6.3).state;
  assert.equal(state.stems.drums.ducked, true);
  state = advancePlayback(state, 7.9).state;
  assert.equal(state.stems.drums.ducked, true);
});

test('start countdown holds the highway with a run-up for charts that open at 0:00', () => {
  const at = (drums: number[], bass: number[] = []) => {
    const notes = (stem: 'drums' | 'bass', times: number[]) =>
      times.map((spotTime, i) => ({ id: `${stem}${i}`, stem, spotTime, lane: 0, type: 'tap' as const, length: 0 }));
    return getStartLeadInSec({
      id: 's',
      title: 's',
      bpm: 120,
      duration: 30,
      beats: [],
      downbeats: [],
      sections: [],
      stems: { drums: notes('drums', drums), bass: notes('bass', bass), guitar: [], piano: [], other: [] },
    });
  };
  assert.equal(at([0]), START_RUNWAY_SEC);
  assert.equal(at([0.25, 2]), START_RUNWAY_SEC - 0.25);
  // Any stem can be switched to during the countdown, so the earliest note wins.
  assert.equal(at([5], [0]), START_RUNWAY_SEC);
  assert.equal(at([1.5]), 0);
  assert.equal(at([]), 0);
});

test('a sustain does not play itself out after a pause: it waits for a finger', () => {
  const base: EngineState = { ...createInitialState(makeFixtureSong(), 5, 1.0), phase: 'playing' };
  const held = handleLanePress(switchStem(base, 'bass').state, 1, 1.0).state;
  const paused = clearAllPressedLanes(advancePlayback(held, 1.3).state);

  const resumed = advancePlayback(paused, 1.31).state;
  assert.equal(resumed.stems.bass.activeHolds.length, 1);
  const gone = advancePlayback(resumed, 1.95);
  assert.equal(gone.events[0].type, 'hold_fail');
  assert.ok(Math.abs(gone.events[0].sustains![0].heldSec - 0.3) < 1e-6);

  const regrabbed = advancePlayback(handleLanePress(resumed, 1, 1.4).state, 1.45).state;
  assert.equal(regrabbed.stems.bass.activeHolds[0].lifted, false);
  assert.equal(advancePlayback(regrabbed, 2.05).events[0].type, 'hold_complete');
});

test('a second finger on a chord bar takes the sustain over', () => {
  const song = makeFixtureSong();
  song.stems.bass = [0, 2].map((lane) => (
    { id: `h${lane}`, stem: 'bass', spotTime: 1, lane, type: 'hold', length: 1, chordId: 'c' }
  ));
  const base: EngineState = { ...createInitialState(song, 5, 1.0), phase: 'playing' };
  const first = handleLanePress(switchStem(base, 'bass').state, 0, 1.0).state;
  const second = handleLanePress(first, 2, 1.02).state;
  const lifted = handleLaneRelease(second, 0, 1.3);
  assert.equal(lifted.events.length, 0);
  assert.ok(lifted.state.stems.bass.activeHolds.every((h) => h.triggerLane === 2));
});

/** The fixture's bass sustain, struck and still running. */
function holdingBass() {
  const start: EngineState = { ...createInitialState(makeFixtureSong(), 4, 1.0), phase: 'playing' };
  const state = switchStem(start, 'bass').state;
  const note = state.song.stems.bass[0];
  const lane = getEffectiveLane(note.lane, 4, state.song.nativeLaneCount);
  return { state: handleLanePress(state, lane, note.spotTime).state, note, lane };
}

test('a hold carried past the end is reported as completed, in full', () => {
  const { state, note } = holdingBass();
  // The song is cut off half way through the sustain.
  const finishAt = note.spotTime + note.length / 2;
  const { state: ended, events } = finalizeSongEnd(state, finishAt);

  assert.equal(ended.phase, 'ended');
  assert.equal(ended.songTime, finishAt);
  assert.equal(ended.stems.bass.noteStatus[note.id], 'hit');
  assert.deepEqual(ended.stems.bass.activeHolds, []);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'hold_complete');
  assert.equal(events[0].songTime, finishAt);
  assert.deepEqual(events[0].sustains, [{ noteId: note.id, heldSec: note.length }]);
  assert.deepEqual(events[0].changedNotes, [{ id: note.id, status: 'hit' }]);
  assert.deepEqual(events[0].lanes, [], 'no bursts after the song is over');

  assert.deepEqual(finalizeSongEnd(ended, finishAt).events, [], 'reported once only');
});

test('a sustain let go and not picked up again is a drop when the song ends', () => {
  const { state, note } = holdingBass();
  const lifted = clearAllPressedLanes({ ...state, songTime: note.spotTime + 0.25 });
  const { state: ended, events } = finalizeSongEnd(lifted, note.spotTime + 0.3);

  assert.equal(ended.stems.bass.noteStatus[note.id], 'missed');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'hold_fail');
  assert.ok(Math.abs(events[0].sustains![0].heldSec - 0.25) < 1e-9, 'only what was held');
  assert.equal(ended.stems.bass.ducked, false, 'the mix is not cut as the music fades');
});
