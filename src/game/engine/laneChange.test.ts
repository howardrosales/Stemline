import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advancePlayback,
  clearAllPressedLanes,
  createInitialState,
  handleLanePress,
  setLaneCount,
} from '../engine';
import type { ChartNote, EngineState, HighwaySong, LaneCount } from '../types';

const hold = (id: string, lane: number, extra: Partial<ChartNote> = {}): ChartNote => ({
  id,
  stem: 'guitar',
  spotTime: 1,
  lane,
  type: 'hold',
  length: 2,
  ...extra,
});

function playing(notes: ChartNote[]): EngineState {
  const song: HighwaySong = {
    id: 'lane-change',
    title: 'Lane change',
    bpm: 120,
    duration: 20,
    beats: [],
    downbeats: [0, 2, 4],
    sections: [{ start: 0, end: 20, label: 'verse' }],
    stems: { drums: [], bass: [], guitar: notes, piano: [], other: [] },
  };
  return { ...createInitialState(song, 5, 1), phase: 'playing' };
}

/** Pause, change the lane count in Settings, resume. */
function changeLanes(state: EngineState, laneCount: LaneCount): EngineState {
  const paused = clearAllPressedLanes({ ...state, phase: 'paused' });
  return { ...setLaneCount(paused, laneCount), phase: 'playing' };
}

test('a sustain already carried stays carried through a lane change', () => {
  let state = playing([hold('a', 1)]);
  state = handleLanePress(state, 1, 1).state;
  state = advancePlayback(state, 2.95).state; // inside the tail grace
  state = changeLanes(state, 4);
  state = advancePlayback(state, 3.01).state;

  assert.equal(state.stems.guitar.noteStatus.a, 'hit');
  assert.equal(state.stems.guitar.ducked, false);
});

test('a sustain not yet carried still has to be pressed again', () => {
  let state = playing([hold('a', 1)]);
  state = handleLanePress(state, 1, 1).state;
  state = advancePlayback(state, 1.5).state;
  state = changeLanes(state, 4);
  state = advancePlayback(state, 1.6).state; // starts the regrab deadline
  state = advancePlayback(state, 2.9).state; // well past it, still no finger

  assert.equal(state.stems.guitar.noteStatus.a, 'missed');
});

test('a chord bar sustain is still held with one finger after lane changes', () => {
  const notes = [hold('a', 0, { chordId: 'c' }), hold('b', 1, { chordId: 'c' }), hold('d', 4)];
  for (const layouts of [[4], [4, 5], [4, 5, 4]] as LaneCount[][]) {
    let state = playing(notes);
    state = handleLanePress(state, 0, 1).state;
    state = handleLanePress(state, 4, 1).state;
    state = advancePlayback(state, 1.5).state;
    for (const laneCount of layouts) state = changeLanes(state, laneCount);

    const { activeHolds } = state.stems.guitar;
    for (const noteId of ['a', 'd']) {
      const lane = activeHolds.find((h) => h.noteId === noteId)!.triggerLane;
      state = handleLanePress(state, lane, 1.5).state;
    }
    state = advancePlayback(state, 3.1).state;

    assert.deepEqual(state.stems.guitar.noteStatus, { a: 'hit', b: 'hit', d: 'hit' }, `${layouts}`);
    assert.equal(state.stems.guitar.ducked, false);
  }
});
