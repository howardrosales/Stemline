/** End of song: closing the state and counting what was hit. */
import { EngineState, StemId } from '../types';

export interface StemMissSummary {
  stem: StemId;
  total: number;
  hit: number;
  missed: number;
}

export interface SongSummary {
  stems: StemMissSummary[];
  totalNotes: number;
  totalHit: number;
  totalMissed: number;
}

/**
 * Transitions the engine cleanly into the 'ended' phase when playback reaches song duration.
 * Any still-active holds on the active stem are finalized as hits instead of abandoned misses.
 */
export function finalizeSongEnd(state: EngineState): EngineState {
  const activeId = state.activeStem;
  const runtime = state.stems[activeId];
  let stems = state.stems;

  if (runtime.activeHolds.length > 0) {
    const noteStatus = { ...runtime.noteStatus };
    for (const hold of runtime.activeHolds) {
      if (noteStatus[hold.noteId] === 'holding') {
        noteStatus[hold.noteId] = hold.lifted ? 'missed' : 'hit';
      }
    }
    stems = { ...state.stems, [activeId]: { ...runtime, noteStatus, activeHolds: [] } };
  }

  return {
    ...state,
    phase: 'ended',
    songTime: state.song.duration,
    pressedLanes: Array(state.laneCount).fill(false),
    stems,
  };
}

/**
 * Computes per-stem missed hit counts across every stem present in the track.
 */
export function computeSongSummary(state: EngineState): SongSummary {
  const stems: StemMissSummary[] = state.availableStems.map((stem) => {
    const notes = state.song.stems[stem];
    const statusMap = state.stems[stem].noteStatus;
    let hit = 0;
    let missed = 0;
    for (const n of notes) {
      const status = statusMap[n.id];
      if (status === 'hit') hit += 1;
      else if (status === 'missed') missed += 1;
    }
    return { stem, total: notes.length, hit, missed };
  });

  const sum = (pick: (s: StemMissSummary) => number) => stems.reduce((n, s) => n + pick(s), 0);
  return {
    stems,
    totalNotes: sum((s) => s.total),
    totalHit: sum((s) => s.hit),
    totalMissed: sum((s) => s.missed),
  };
}
