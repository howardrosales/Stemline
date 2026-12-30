/** The per-frame clock step: settles sustains and marks notes that went by. */
import {
  ActiveHold,
  ChartNote,
  EngineFeedbackEvent,
  EngineState,
  HIT_WINDOW_LATE,
  HOLD_REGRAB_SEC,
  NoteStatus,
  NoteStatusDelta,
  StemRuntimeState,
  SWITCH_GRACE_SEC,
} from '../types';
import { getChordMembers } from './chords';
import { screenLane } from './lanes';
import { EngineResult } from './result';

/** The active stem's runtime while one step is editing it. */
interface Draft {
  readonly original: StemRuntimeState;
  noteStatus: Record<string, NoteStatus>;
  activeHolds: ActiveHold[];
  ducked: boolean;
  changed: boolean;
  events: EngineFeedbackEvent[];
}

/** Copies the status map on first write, so an idle frame allocates nothing. */
function writableStatus(draft: Draft): Record<string, NoteStatus> {
  if (draft.noteStatus === draft.original.noteStatus) {
    draft.noteStatus = { ...draft.original.noteStatus };
  }
  return draft.noteStatus;
}

/** A lifted sustain is picked up again, or gets a deadline to be. */
function refreshLiftedHold(
  hold: ActiveHold,
  pressedLanes: readonly boolean[],
  judgeTime: number
): ActiveHold {
  if (!hold.lifted) return hold;
  const lane = hold.lanes.find((l) => pressedLanes[l]);
  if (lane !== undefined) {
    return { ...hold, triggerLane: lane, lifted: false, regrabUntil: undefined };
  }
  if (hold.regrabUntil === undefined) {
    return { ...hold, regrabUntil: judgeTime + HOLD_REGRAB_SEC };
  }
  return hold;
}

/** Ends the holds that were carried to the end, or left without a finger too long. */
function settleActiveHolds(
  state: EngineState,
  draft: Draft,
  songTime: number,
  judgeTime: number
): void {
  if (draft.activeHolds.length === 0) return;
  const remaining: ActiveHold[] = [];
  let holdsChanged = false;

  for (const before of draft.activeHolds) {
    const hold = refreshLiftedHold(before, state.pressedLanes, judgeTime);
    if (hold !== before) holdsChanged = true;

    const dropped = hold.lifted && judgeTime >= Math.min(hold.regrabUntil!, hold.endTime);
    if (!dropped && (hold.lifted || judgeTime < hold.endTime)) {
      remaining.push(hold);
      continue;
    }

    const status: NoteStatus = dropped ? 'missed' : 'hit';
    writableStatus(draft)[hold.noteId] = status;
    if (dropped) draft.ducked = true;
    holdsChanged = true;
    const heldSec = dropped ? (hold.liftedSec ?? 0) : hold.lengthSec;
    draft.events.push({
      type: dropped ? 'hold_fail' : 'hold_complete',
      stem: state.activeStem,
      lanes: hold.lanes,
      songTime,
      chord: Boolean(hold.chordId),
      holdSec: hold.lengthSec,
      sustains: [{ noteId: hold.noteId, heldSec }],
      changedNotes: [{ id: hold.noteId, status }],
    });
  }

  if (holdsChanged) {
    draft.activeHolds = remaining;
    draft.changed = true;
  }
}

/** Marks one target (a note, or a whole chord bar) as missed and reports it. */
function missTarget(
  state: EngineState,
  draft: Draft,
  note: ChartNote,
  songTime: number,
  judgeTime: number
): void {
  // Notes that went by before the player could react to a switch here are not
  // mistakes: they never cut the audio and never count against the run.
  const wasPlayable =
    state.activeSince === undefined || note.spotTime >= state.activeSince + SWITCH_GRACE_SEC;
  const noteStatus = writableStatus(draft);
  const lanes: number[] = [];
  const changedNotes: NoteStatusDelta[] = [];

  for (const member of getChordMembers(state.song.stems[state.activeStem], note)) {
    if (noteStatus[member.id] !== 'pending') continue;
    noteStatus[member.id] = 'missed';
    lanes.push(screenLane(state, member.lane));
    changedNotes.push({ id: member.id, status: 'missed' });
  }

  if (wasPlayable) draft.ducked = true;
  draft.changed = true;
  draft.events.push({
    type: 'miss',
    stem: state.activeStem,
    lanes: Array.from(new Set(lanes)),
    songTime,
    chord: Boolean(note.chordId),
    timingDelta: judgeTime - note.spotTime,
    noteTime: note.spotTime,
    stale: !wasPlayable,
    changedNotes,
  });
}

/**
 * Advances simulation clock against live songTime (aligned to Web Audio clock).
 * Handles missed pending notes and completed holds.
 */
export function advancePlayback(state: EngineState, songTime: number): EngineResult {
  const activeId = state.activeStem;
  const runtime = state.stems[activeId];
  const draft: Draft = {
    original: runtime,
    noteStatus: runtime.noteStatus,
    activeHolds: runtime.activeHolds,
    ducked: runtime.ducked,
    changed: false,
    events: [],
  };
  // Judging runs on the player's calibrated clock; drawing keeps the audio clock.
  const judgeTime = songTime - (state.inputOffsetSec ?? 0);

  settleActiveHolds(state, draft, songTime, judgeTime);

  // Miss any pending notes that passed the late window on the ACTIVE stem.
  for (const note of state.song.stems[activeId]) {
    if (draft.noteStatus[note.id] !== 'pending') continue;
    if (judgeTime > note.spotTime + HIT_WINDOW_LATE) {
      missTarget(state, draft, note, songTime, judgeTime);
    }
  }

  const { changed, events } = draft;
  if (!changed && songTime === state.songTime) {
    return { state, events };
  }

  const nextRuntime: StemRuntimeState = {
    ducked: draft.ducked,
    noteStatus: draft.noteStatus,
    activeHolds: draft.activeHolds,
  };
  return {
    state: {
      ...state,
      songTime,
      stems: changed ? { ...state.stems, [activeId]: nextRuntime } : state.stems,
    },
    events,
  };
}
