/** Judging a lane press. */
import {
  ActiveHold,
  ChartNote,
  DEAD_ON_SEC,
  EngineState,
  HIT_WINDOW_EARLY,
  HIT_WINDOW_LATE,
  NoteStatusDelta,
  STALE_LATE_SEC,
} from '../types';
import { getChordMembers } from './chords';
import { screenLane } from './lanes';
import { EngineResult } from './result';

/** Extra leniency (s) for a second finger landing on a chord that already triggered. */
const CHORD_STRAGGLER_GRACE = 0.06;

/**
 * A press that found no pending note is a bad strum, except when it cannot be a
 * mistake: the lead-in countdown, while a sustain is held, or an extra finger on
 * a note or chord that has just been hit.
 */
function isOverstrum(state: EngineState, lane: number, songTime: number): boolean {
  const runtime = state.stems[state.activeStem];
  if (songTime < 0 || runtime.activeHolds.length > 0) return false;
  return !state.song.stems[state.activeStem].some((note) => {
    const status = runtime.noteStatus[note.id];
    if (status !== 'hit' && status !== 'holding') return false;
    const delta = songTime - note.spotTime;
    return (
      delta >= -HIT_WINDOW_EARLY &&
      delta <= HIT_WINDOW_LATE + CHORD_STRAGGLER_GRACE &&
      screenLane(state, note.lane) === lane
    );
  });
}

/**
 * Notes are taken in order: the oldest pending one in this lane's window, unless
 * it is already well late and a newer one is dead on (the player skipped it).
 */
function findPressTarget(state: EngineState, lane: number, judgeTime: number): ChartNote | null {
  const runtime = state.stems[state.activeStem];
  let oldest: ChartNote | null = null;
  let closest: ChartNote | null = null;
  let closestDist = Infinity;

  for (const note of state.song.stems[state.activeStem]) {
    if (runtime.noteStatus[note.id] !== 'pending') continue;
    if (screenLane(state, note.lane) !== lane) continue;

    const delta = judgeTime - note.spotTime;
    if (delta < -HIT_WINDOW_EARLY || delta > HIT_WINDOW_LATE) continue;
    if (!oldest || note.spotTime < oldest.spotTime) oldest = note;
    const dist = Math.abs(delta);
    if (dist < closestDist) {
      closestDist = dist;
      closest = note;
    }
  }

  const skippedOldest =
    oldest && closestDist <= DEAD_ON_SEC && judgeTime - oldest.spotTime > STALE_LATE_SEC;
  return skippedOldest ? closest : oldest;
}

/**
 * Every note one press triggers: the full chord group (Rule 3), plus notes on the
 * same beat line that share an on-screen lane (5 lanes shown as 4).
 */
function collectTargetNotes(state: EngineState, target: ChartNote, lane: number): ChartNote[] {
  const notes = state.song.stems[state.activeStem];
  const members = [...getChordMembers(notes, target)];
  for (const note of notes) {
    if (Math.abs(note.spotTime - target.spotTime) > 0.005 || members.includes(note)) continue;
    if (screenLane(state, note.lane) !== lane) continue;
    for (const m of getChordMembers(notes, note)) {
      if (!members.includes(m)) members.push(m);
    }
  }
  return members;
}

/** Marks the pending members as hit, starting a sustain for each long one. */
function strikeNotes(state: EngineState, members: readonly ChartNote[], lane: number) {
  const runtime = state.stems[state.activeStem];
  const noteStatus = { ...runtime.noteStatus };
  const activeHolds: ActiveHold[] = runtime.activeHolds.slice();
  const hitLanes: number[] = [];
  const changedNotes: NoteStatusDelta[] = [];
  let startedHold = false;
  // A bar may lie over a running sustain. The finger holding that one must not
  // count as a spare for a sustain started by this bar.
  const taken = new Set(runtime.activeHolds.map((h) => h.triggerLane));
  const chordLanes = Array.from(new Set(members.map((m) => screenLane(state, m.lane)))).filter(
    (l) => l === lane || !taken.has(l)
  );

  for (const m of members) {
    if (noteStatus[m.id] !== 'pending') continue;
    const noteLane = screenLane(state, m.lane);
    hitLanes.push(noteLane);

    const isHold = m.type === 'hold' && m.length > 0;
    const status = isHold ? 'holding' : 'hit';
    noteStatus[m.id] = status;
    changedNotes.push({ id: m.id, status });
    if (!isHold) continue;

    activeHolds.push({
      noteId: m.id,
      chordId: m.chordId,
      endTime: m.spotTime + m.length,
      triggerLane: lane,
      lengthSec: m.length,
      lanes: m.chordId ? chordLanes : [noteLane],
    });
    startedHold = true;
  }

  return { noteStatus, activeHolds, hitLanes, changedNotes, startedHold };
}

/** A tap that found nothing to hit. */
function emptyTap(
  state: EngineState,
  pressedLanes: boolean[],
  lane: number,
  songTime: number,
  judgeTime: number
): EngineResult {
  const activeId = state.activeStem;
  const overstrum = isOverstrum(state, lane, judgeTime);
  return {
    state: {
      ...state,
      pressedLanes,
      stems: overstrum
        ? { ...state.stems, [activeId]: { ...state.stems[activeId], ducked: true } }
        : state.stems,
    },
    events: [
      {
        type: 'empty_tap',
        stem: activeId,
        lanes: [lane],
        songTime,
        chord: false,
        overstrum,
      },
    ],
  };
}

/**
 * Whole-column press handler (game-rules.md):
 * - Press anywhere in lane; timing decides.
 * - Chords: pressing ANY member triggers the entire chord at this press's timing.
 * - A tap with no note to hit is a bad strum: it cuts the part (see isOverstrum).
 * - One hit brings a cut part straight back.
 */
export function handleLanePress(state: EngineState, lane: number, songTime: number): EngineResult {
  if (lane < 0 || lane >= state.laneCount) {
    return { state, events: [] };
  }

  const pressedLanes = state.pressedLanes.slice();
  pressedLanes[lane] = true;

  if (state.phase !== 'playing') {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const activeId = state.activeStem;
  const judgeTime = songTime - (state.inputOffsetSec ?? 0);
  const target = findPressTarget(state, lane, judgeTime);
  if (!target) return emptyTap(state, pressedLanes, lane, songTime, judgeTime);

  const members = collectTargetNotes(state, target, lane);
  const { noteStatus, activeHolds, hitLanes, changedNotes, startedHold } = strikeNotes(
    state,
    members,
    lane
  );
  const uniqueLanes = Array.from(new Set(hitLanes));

  return {
    state: {
      ...state,
      pressedLanes,
      // Guitar Hero recovery: a single hit restores the part at once.
      stems: { ...state.stems, [activeId]: { ducked: false, noteStatus, activeHolds } },
    },
    events: [
      {
        type: startedHold ? 'hold_start' : 'hit',
        stem: activeId,
        lanes: uniqueLanes,
        songTime,
        chord: uniqueLanes.length > 1,
        timingDelta: judgeTime - target.spotTime,
        noteTime: target.spotTime,
        changedNotes,
      },
    ],
  };
}
