/** Creating, resetting and reconfiguring the engine state. */
import {
  ChartNote,
  EngineState,
  HighwaySong,
  LANE_COUNT,
  StemId,
  StemRuntimeState,
} from '../types';
import { getAvailableStems, getSpawnStem } from './lanes';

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
  scrollSpeed: number = 0.8
): EngineState {
  return {
    song,
    scrollSpeed,
    phase: 'title',
    activeStem: getSpawnStem(song),
    availableStems: getAvailableStems(song),
    pressedLanes: Array(LANE_COUNT).fill(false),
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
    pressedLanes: Array(LANE_COUNT).fill(false),
    songTime: 0,
    activeSince: undefined,
  };
}

export function setScrollSpeed(state: EngineState, scrollSpeed: number): EngineState {
  const clamped = Math.max(0.6, Math.min(2.2, Number(scrollSpeed.toFixed(2))));
  return {
    ...state,
    scrollSpeed: clamped,
  };
}
