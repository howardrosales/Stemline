/** End of song: closing the state and counting what was hit. */
import { EngineFeedbackEvent, EngineState, StemId } from '../types';
import { EngineResult } from './result';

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
 * Closes the run at `finishAt` (the end of the file, or earlier when only silence
 * is left) and settles the sustains still running on the active stem: one still
 * under a finger counts as carried and pays in full, one that was let go and not
 * picked up again is a drop. The events report both, for scoring.
 *
 * They name no lanes, so nothing bursts at the receptors once the song is over,
 * and the mix is left alone: a drop here does not cut the part as the music fades.
 */
export function finalizeSongEnd(
  state: EngineState,
  finishAt: number = state.song.duration
): EngineResult {
  const activeId = state.activeStem;
  const runtime = state.stems[activeId];
  const events: EngineFeedbackEvent[] = [];
  let stems = state.stems;

  if (runtime.activeHolds.length > 0) {
    const noteStatus = { ...runtime.noteStatus };
    for (const hold of runtime.activeHolds) {
      if (noteStatus[hold.noteId] !== 'holding') continue;
      const status = hold.lifted ? 'missed' : 'hit';
      noteStatus[hold.noteId] = status;
      events.push({
        type: hold.lifted ? 'hold_fail' : 'hold_complete',
        stem: activeId,
        lanes: [],
        songTime: finishAt,
        chord: Boolean(hold.chordId),
        holdSec: hold.lengthSec,
        sustains: [
          { noteId: hold.noteId, heldSec: hold.lifted ? (hold.liftedSec ?? 0) : hold.lengthSec },
        ],
        changedNotes: [{ id: hold.noteId, status }],
      });
    }
    stems = { ...state.stems, [activeId]: { ...runtime, noteStatus, activeHolds: [] } };
  }

  return {
    state: {
      ...state,
      phase: 'ended',
      songTime: finishAt,
      pressedLanes: Array(state.laneCount).fill(false),
      stems,
    },
    events,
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
