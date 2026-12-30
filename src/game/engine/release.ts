/** Fingers coming off (or being noted without judging). */
import { ActiveHold, EngineFeedbackEvent, EngineState, StemId } from '../types';
import { EngineResult } from './result';
import { isCarried, sustainHeldSec } from './sustain';

/** One event covering every sustain that ended the same way on this release. */
function releaseReport(
  type: 'hold_complete' | 'hold_fail',
  holds: ActiveHold[],
  stem: StemId,
  songTime: number,
  judgeTime: number
): EngineFeedbackEvent {
  const completed = type === 'hold_complete';
  return {
    type,
    stem,
    lanes: Array.from(new Set(holds.flatMap((h) => h.lanes))),
    songTime,
    chord: holds.some((h) => Boolean(h.chordId)),
    holdSec: holds.reduce((sum, h) => sum + h.lengthSec, 0),
    sustains: holds.map((h) => ({
      noteId: h.noteId,
      heldSec: completed ? h.lengthSec : sustainHeldSec(h, judgeTime),
    })),
    changedNotes: holds.map((h) => ({ id: h.noteId, status: completed ? 'hit' : 'missed' })),
  };
}

/**
 * Lane release handler (game-rules.md):
 * - Lifting within the tail grace carries the sustain: full points.
 * - Lifting earlier ends it there: points earned so far are kept and the part is
 *   cut until the next hit (Guitar Hero).
 * - Holding past the end is harmless (already completed by advancePlayback).
 * - On a chord bar, another finger already on the chord takes the sustain over.
 */
export function handleLaneRelease(
  state: EngineState,
  lane: number,
  songTime: number
): EngineResult {
  if (lane < 0 || lane >= state.laneCount) {
    return { state, events: [] };
  }

  const pressedLanes = state.pressedLanes.slice();
  pressedLanes[lane] = false;

  if (state.phase !== 'playing') {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const activeId = state.activeStem;
  const runtime = state.stems[activeId];
  if (!runtime.activeHolds.some((h) => h.triggerLane === lane && !h.lifted)) {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const judgeTime = songTime - (state.inputOffsetSec ?? 0);
  const noteStatus = { ...runtime.noteStatus };
  let ducked = runtime.ducked;
  const remaining: ActiveHold[] = [];
  const carried: ActiveHold[] = [];
  const dropped: ActiveHold[] = [];

  for (const hold of runtime.activeHolds) {
    if (hold.triggerLane !== lane || hold.lifted) {
      remaining.push(hold);
      continue;
    }
    const spare = hold.lanes.find((l) => pressedLanes[l]);
    if (isCarried(hold, judgeTime)) {
      noteStatus[hold.noteId] = 'hit';
      carried.push(hold);
    } else if (spare !== undefined) {
      remaining.push({ ...hold, triggerLane: spare });
    } else {
      noteStatus[hold.noteId] = 'missed';
      ducked = true;
      dropped.push(hold);
    }
  }

  const events: EngineFeedbackEvent[] = [];
  if (carried.length > 0) {
    events.push(releaseReport('hold_complete', carried, activeId, songTime, judgeTime));
  }
  if (dropped.length > 0) {
    events.push(releaseReport('hold_fail', dropped, activeId, songTime, judgeTime));
  }

  return {
    state: {
      ...state,
      pressedLanes,
      stems: { ...state.stems, [activeId]: { ducked, noteStatus, activeHolds: remaining } },
    },
    events,
  };
}

/**
 * Every finger is gone (pause, lost focus, tab hidden). Running sustains do not
 * play themselves out: they wait for a finger again, unless already carried.
 */
export function clearAllPressedLanes(state: EngineState): EngineState {
  const runtime = state.stems[state.activeStem];
  const judgeTime = state.songTime - (state.inputOffsetSec ?? 0);
  const loose = (h: ActiveHold) => !h.lifted && !isCarried(h, judgeTime);
  const waiting = runtime.activeHolds.some((h) => loose(h) || h.regrabUntil !== undefined);
  if (!waiting && !state.pressedLanes.some(Boolean)) return state;

  const lift = (h: ActiveHold): ActiveHold =>
    loose(h)
      ? { ...h, lifted: true, liftedSec: sustainHeldSec(h, judgeTime), regrabUntil: undefined }
      : { ...h, regrabUntil: undefined };

  return {
    ...state,
    stems: waiting
      ? {
          ...state.stems,
          [state.activeStem]: { ...runtime, activeHolds: runtime.activeHolds.map(lift) },
        }
      : state.stems,
    pressedLanes: Array(state.laneCount).fill(false),
  };
}

/** Records a finger going down or up without judging it (during a countdown). */
export function setLanePressed(state: EngineState, lane: number, pressed: boolean): EngineState {
  if (lane < 0 || lane >= state.laneCount || state.pressedLanes[lane] === pressed) return state;
  const pressedLanes = state.pressedLanes.slice();
  pressedLanes[lane] = pressed;
  return { ...state, pressedLanes };
}
