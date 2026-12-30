/** Instant stem switching. */
import { EngineFeedbackEvent, EngineState, StemId, StemRuntimeState } from '../types';
import { EngineResult } from './result';
import { sustainHeldSec } from './sustain';

/** Ends every running sustain on the stem being left. */
function abandonHolds(state: EngineState, stem: StemId) {
  const runtime = state.stems[stem];
  const holds = runtime.activeHolds;
  const judgeTime = state.songTime - (state.inputOffsetSec ?? 0);

  const noteStatus = { ...runtime.noteStatus };
  for (const hold of holds) noteStatus[hold.noteId] = 'missed';

  const event: EngineFeedbackEvent = {
    type: 'hold_fail',
    stem,
    lanes: Array.from(new Set(holds.map((h) => h.triggerLane))),
    songTime: state.songTime,
    chord: false,
    holdSec: holds.reduce((sum, h) => sum + h.lengthSec, 0),
    sustains: holds.map((h) => ({ noteId: h.noteId, heldSec: sustainHeldSec(h, judgeTime) })),
    changedNotes: holds.map((h) => ({ id: h.noteId, status: 'missed' })),
    bySwitch: true,
  };
  const next: StemRuntimeState = { ducked: false, noteStatus, activeHolds: [] };
  return { runtime: next, event };
}

/**
 * Instant stem switch (game-rules.md):
 * - No queue; switches immediately if the target stem has a highway.
 * - Switching mid-hold ends the sustain there; the points carried so far are kept.
 */
export function switchStem(state: EngineState, targetStem: StemId): EngineResult {
  if (targetStem === state.activeStem || !state.availableStems.includes(targetStem)) {
    return { state, events: [] };
  }

  const events: EngineFeedbackEvent[] = [];
  const prevId = state.activeStem;
  let stems = state.stems;

  if (stems[prevId].activeHolds.length > 0) {
    const { runtime, event } = abandonHolds(state, prevId);
    stems = { ...stems, [prevId]: runtime };
    events.push(event);
  }

  // Only the part you are playing can be cut out; the one you leave rejoins the band.
  if (stems[prevId].ducked) {
    stems = { ...stems, [prevId]: { ...stems[prevId], ducked: false } };
  }

  events.push({
    type: 'switch',
    stem: targetStem,
    lanes: [],
    songTime: state.songTime,
    chord: false,
  });

  return {
    state: { ...state, activeStem: targetStem, activeSince: state.songTime, stems },
    events,
  };
}
