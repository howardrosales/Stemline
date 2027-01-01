/** Creating, resetting and reconfiguring the engine state. */
import { laneView } from '../laneLayout';
import {
  ActiveHold,
  ChartNote,
  EngineState,
  HighwaySong,
  LaneCount,
  StemId,
  StemRuntimeState,
} from '../types';
import { getAvailableStems, getSpawnStem } from './lanes';
import { isCarried, sustainHeldSec } from './sustain';

function createEmptyStemRuntime(notes: readonly ChartNote[]): StemRuntimeState {
  const noteStatus: StemRuntimeState['noteStatus'] = {};
  for (const n of notes) {
    noteStatus[n.id] = 'pending';
  }
  return {
    ducked: false,
    noteStatus,
    activeHolds: [],
  };
}

function createStemRuntimes(song: HighwaySong): Record<StemId, StemRuntimeState> {
  return {
    drums: createEmptyStemRuntime(song.stems.drums),
    bass: createEmptyStemRuntime(song.stems.bass),
    guitar: createEmptyStemRuntime(song.stems.guitar),
    piano: createEmptyStemRuntime(song.stems.piano),
  };
}

export function createInitialState(
  song: HighwaySong,
  laneCount: LaneCount = 4,
  scrollSpeed: number = 0.8
): EngineState {
  return {
    song: laneView(song, laneCount),
    laneCount,
    scrollSpeed,
    phase: 'title',
    activeStem: getSpawnStem(song),
    availableStems: getAvailableStems(song),
    pressedLanes: Array(laneCount).fill(false),
    stems: createStemRuntimes(song),
    songTime: 0,
    muted: false,
    loopCount: 0,
  };
}

export function resetSongRuntime(state: EngineState): EngineState {
  return {
    ...state,
    stems: createStemRuntimes(state.song),
    pressedLanes: Array(state.laneCount).fill(false),
    songTime: 0,
    activeSince: undefined,
  };
}

/**
 * Running sustains follow their notes into the new layout and wait for a finger,
 * unless already carried (the same rule as clearAllPressedLanes).
 */
function moveHoldsToLayout(state: EngineState, song: HighwaySong): EngineState['stems'] {
  const runtime = state.stems[state.activeStem];
  if (runtime.activeHolds.length === 0) return state.stems;

  const laneOf = new Map(song.stems[state.activeStem].map((n) => [n.id, n.lane]));
  const judgeTime = state.songTime - (state.inputOffsetSec ?? 0);
  const activeHolds = runtime.activeHolds.map((h) => {
    const moved = { ...h, triggerLane: laneOf.get(h.noteId) ?? 0 };
    if (!h.lifted && isCarried(h, judgeTime)) return moved;
    return { ...moved, lifted: true, liftedSec: sustainHeldSec(h, judgeTime) };
  });
  return { ...state.stems, [state.activeStem]: { ...runtime, activeHolds } };
}

export function setLaneCount(state: EngineState, laneCount: LaneCount): EngineState {
  if (state.laneCount === laneCount) return state;
  const song = laneView(state.song, laneCount);
  return {
    ...state,
    song,
    stems: moveHoldsToLayout(state, song),
    laneCount,
    pressedLanes: Array(laneCount).fill(false),
  };
}

export function setScrollSpeed(state: EngineState, scrollSpeed: number): EngineState {
  const clamped = Math.max(0.6, Math.min(2.2, Number(scrollSpeed.toFixed(2))));
  return {
    ...state,
    scrollSpeed: clamped,
  };
}
