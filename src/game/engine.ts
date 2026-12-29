import {
  BASE_LOOKAHEAD_SEC,
  ChartNote,
  EngineFeedbackEvent,
  EngineState,
  HIT_WINDOW_EARLY,
  HIT_WINDOW_LATE,
  ActiveHold,
  HOLD_REGRAB_SEC,
  HOLD_TAIL_GRACE,
  HighwaySong,
  LaneCount,
  NoteStatus,
  NoteStatusDelta,
  SPATIAL_STEM_ORDER,
  StemId,
  StemRuntimeState,
  SWITCH_GRACE_SEC,
  DEAD_ON_SEC,
  STALE_LATE_SEC,
} from './types';
import { laneView } from './laneLayout';

/** Lift-off forgiveness, never more than a short sustain can spare. */
export function tailGraceSec(lengthSec: number): number {
  return Math.min(HOLD_TAIL_GRACE, lengthSec * 0.4);
}

/** Seconds of the tail that have crossed the line while being held. */
export function sustainHeldSec(hold: ActiveHold, judgeTime: number): number {
  if (hold.lifted) return hold.liftedSec ?? 0;
  return Math.max(0, Math.min(hold.lengthSec, judgeTime - (hold.endTime - hold.lengthSec)));
}

function isCarried(hold: ActiveHold, judgeTime: number): boolean {
  return judgeTime >= hold.endTime - tailGraceSec(hold.lengthSec);
}

/** Extra leniency (s) for a second finger landing on a chord that already triggered. */
const CHORD_STRAGGLER_GRACE = 0.06;

export function getAvailableStems(song: HighwaySong): StemId[] {
  return SPATIAL_STEM_ORDER.filter((stem) => song.stems[stem].length > 0);
}

/**
 * Rule from charting-rules.md:
 * Spawn = busiest stem within the first section that has events.
 */
export function getSpawnStem(song: HighwaySong): StemId {
  const available = getAvailableStems(song);
  if (available.length === 0) return 'drums';

  for (const section of song.sections) {
    let bestStem: StemId | null = null;
    let bestCount = 0;
    for (const stem of available) {
      const count = song.stems[stem].filter(
        (n) => n.spotTime >= section.start && n.spotTime < section.end
      ).length;
      if (count > bestCount) {
        bestCount = count;
        bestStem = stem;
      }
    }
    if (bestStem) return bestStem;
  }

  return available[0];
}

export function getEffectiveLane(
  rawLane: number,
  laneCount: LaneCount,
  nativeLaneCount: LaneCount = 5
): number {
  const clamped = Math.max(0, Math.min(nativeLaneCount - 1, rawLane));
  if (nativeLaneCount === laneCount) {
    return clamped;
  }
  if (nativeLaneCount === 4 && laneCount === 5) {
    // Symmetrical 4 -> 5 expansion preserving left-to-right order
    return clamped >= 2 ? clamped + 1 : clamped;
  }
  // Clean 5 -> 4 remap preserving left-to-right spatial order
  if (clamped <= 1) return clamped;
  if (clamped === 2) return 1;
  return clamped - 1;
}

/**
 * Groups simultaneous notes by chordId, returning effective lanes for each member.
 */
export function getChordMembers(
  notes: readonly ChartNote[],
  target: ChartNote
): ChartNote[] {
  if (!target.chordId) return [target];
  return notes.filter((n) => n.chordId === target.chordId);
}

/**
 * Counts how many independent touch targets exist at a given spotTime
 * (notes sharing a chordId count as 1 target since pressing any member triggers all).
 */
export function countIndependentGroupsAtTime(
  notes: readonly ChartNote[],
  spotTime: number,
  toleranceSec = 0.005
): number {
  const seenChords = new Set<string>();
  let singles = 0;
  for (const n of notes) {
    if (Math.abs(n.spotTime - spotTime) > toleranceSec) continue;
    if (n.chordId) seenChords.add(n.chordId);
    else singles += 1;
  }
  return seenChords.size + singles;
}

/**
 * Ensures no onset ever requires more than `maxGroups` simultaneous independent
 * touches (default 2 for two-thumb mobile play):
 * - 1 or 2 simultaneous notes stay ungrouped (no connecting bar) since mobile
 *   handles them directly with two thumbs.
 * - 3+ simultaneous notes merge the closest adjacent pair into a chord bar group
 *   until the independent group count fits within `maxGroups`.
 */
export function enforceMobileGroupLimit(
  notes: readonly ChartNote[],
  maxGroups = 2,
  toleranceSec = 0.005
): ChartNote[] {
  const result = notes.map((n) => ({ ...n }));
  const clusters: number[][] = [];

  for (let i = 0; i < result.length; i++) {
    let matched: number[] | null = null;
    for (const c of clusters) {
      if (Math.abs(result[c[0]].spotTime - result[i].spotTime) <= toleranceSec) {
        matched = c;
        break;
      }
    }
    if (matched) matched.push(i);
    else clusters.push([i]);
  }

  let autoSeq = 0;
  for (const indices of clusters) {
    if (indices.length <= maxGroups) {
      for (const idx of indices) {
        delete result[idx].chordId;
      }
      continue;
    }

    // Start fresh for 3+ simultaneous notes and only group adjacent pairs as needed.
    for (const idx of indices) {
      delete result[idx].chordId;
    }

    // Sort indices left-to-right by lane so adjacent notes merge naturally.
    indices.sort((a, b) => result[a].lane - result[b].lane);

    const getGroups = () => {
      const groupKeys: string[] = [];
      const keySet = new Set<string>();
      for (const idx of indices) {
        const key = result[idx].chordId ?? `__single_${idx}`;
        if (!keySet.has(key)) {
          keySet.add(key);
          groupKeys.push(key);
        }
      }
      return groupKeys;
    };

    let groups = getGroups();
    while (groups.length > maxGroups) {
      // Find the two adjacent notes belonging to different groups with the smallest lane gap.
      let bestPair: [number, number] | null = null;
      let bestGap = Infinity;
      for (let i = 0; i < indices.length - 1; i++) {
        const idxA = indices[i];
        const idxB = indices[i + 1];
        const keyA = result[idxA].chordId ?? `__single_${idxA}`;
        const keyB = result[idxB].chordId ?? `__single_${idxB}`;
        if (keyA === keyB) continue;
        const gap = Math.abs(result[idxB].lane - result[idxA].lane);
        if (gap < bestGap) {
          bestGap = gap;
          bestPair = [idxA, idxB];
        }
      }
      if (!bestPair) break;

      const [idxA, idxB] = bestPair;
      const mergedId =
        result[idxA].chordId ??
        result[idxB].chordId ??
        `grp_${result[idxA].stem}_${++autoSeq}`;
      const oldA = result[idxA].chordId;
      const oldB = result[idxB].chordId;
      for (const idx of indices) {
        if (
          idx === idxA ||
          idx === idxB ||
          (oldA && result[idx].chordId === oldA) ||
          (oldB && result[idx].chordId === oldB)
        ) {
          result[idx].chordId = mergedId;
        }
      }
      groups = getGroups();
    }
  }

  return result;
}

export function getLookaheadSec(scrollSpeed: number): number {
  const clamped = Math.max(0.5, Math.min(2.5, scrollSpeed));
  return BASE_LOOKAHEAD_SEC / clamped;
}

/**
 * True 3D pinhole perspective projection ratio d:
 * 0 = far horizon, 1 = judgment line, >1 = past judgment line toward player.
 * Maps constant-speed world travel along the tilted highway plane using exact 1/Z
 * division matching the fretboard trapezoid ratio (q = judgeHalfW / topHalfW),
 * eliminating aspect-ratio squishing and judgment-line velocity kinks.
 */
export function projectTimeToDepth(
  noteTime: number,
  songTime: number,
  lookaheadSec: number,
  perspectiveRatio = 3.2
): number {
  const safeLookahead = Math.max(0.05, lookaheadSec);
  const q = Math.max(1.2, perspectiveRatio);
  const rem = (noteTime - songTime) / safeLookahead;
  const minZ = 0.15;
  const z = 1 + (q - 1) * rem;

  if (z <= minZ) {
    // Passed behind the near camera plane: continue monotonically past cull depth
    const remAtMin = (minZ - 1) / (q - 1);
    const depthAtMin = (1 - remAtMin) / minZ;
    return depthAtMin + (minZ - z) * 4;
  }

  return (1 - rem) / z;
}

export const COUNTDOWN_SECONDS = 3;

/**
 * Returns true when at least one unjudged (pending or holding) note on `activeStem`
 * is currently visible on the highway at `songTime`. Used for both start and resume
 * 3-second countdowns so empty gaps launch immediately without unnecessary waiting.
 */
export function hasVisibleNotesForCountdown(
  song: HighwaySong,
  activeStem: StemId,
  songTime: number,
  scrollSpeed: number,
  noteStatus?: Record<string, NoteStatus>,
  perspectiveRatio = 3.2,
  lookaheadScale = 1
): boolean {
  const notes = song.stems[activeStem];
  if (!notes || notes.length === 0) return false;
  const lookahead = getLookaheadSec(scrollSpeed) * Math.max(0.5, lookaheadScale);
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    if (noteStatus) {
      const status = noteStatus[note.id];
      if (status === 'hit' || status === 'missed') continue;
    }
    const depth = projectTimeToDepth(note.spotTime, songTime, lookahead, perspectiveRatio);
    if (depth > 0.005 && depth <= 1.25) {
      return true;
    }
    if (note.type === 'hold' && note.length > 0) {
      const tailTime = note.spotTime + note.length;
      const tailDepth = projectTimeToDepth(tailTime, songTime, lookahead, perspectiveRatio);
      if (tailDepth > 0.005 && tailTime >= songTime && note.spotTime <= songTime + lookahead) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true when at least one note on the active starting stem is already visible
 * on the highway horizon at songTime = 0, meaning the player needs a 3s lead-in countdown.
 */
export function shouldStartWithCountdown(
  song: HighwaySong,
  activeStem: StemId,
  scrollSpeed: number,
  perspectiveRatio = 3.2,
  lookaheadScale = 1
): boolean {
  return hasVisibleNotesForCountdown(
    song,
    activeStem,
    0,
    scrollSpeed,
    undefined,
    perspectiveRatio,
    lookaheadScale
  );
}

/** Least time a note gets to travel before it reaches the line after a start countdown. */
export const START_RUNWAY_SEC = 1;

/**
 * The highway is held still during the start countdown. A chart that opens on (or
 * very near) 0:00 would freeze its first note on the judgment line, so the held
 * clock is set back just far enough to give that note a run-up once "1" clears.
 * Checks every stem, because the player can switch during the countdown.
 */
export function getStartLeadInSec(song: HighwaySong): number {
  let first = Infinity;
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const note of song.stems[stem]) first = Math.min(first, note.spotTime);
  }
  return first === Infinity ? 0 : Math.max(0, START_RUNWAY_SEC - Math.max(0, first));
}

function createEmptyStemRuntime(notes: readonly ChartNote[]): StemRuntimeState {
  const noteStatus: Record<string, StemRuntimeState['noteStatus'][string]> = {};
  for (const n of notes) {
    noteStatus[n.id] = 'pending';
  }
  return {
    ducked: false,
    noteStatus,
    activeHolds: [],
  };
}

export function createInitialState(
  song: HighwaySong,
  laneCount: LaneCount = 4,
  scrollSpeed: number = 0.8
): EngineState {
  const availableStems = getAvailableStems(song);
  const activeStem = getSpawnStem(song);
  const stems: Record<StemId, StemRuntimeState> = {
    drums: createEmptyStemRuntime(song.stems.drums),
    bass: createEmptyStemRuntime(song.stems.bass),
    guitar: createEmptyStemRuntime(song.stems.guitar),
    piano: createEmptyStemRuntime(song.stems.piano),
    other: createEmptyStemRuntime(song.stems.other),
  };

  return {
    song: laneView(song, laneCount),
    laneCount,
    scrollSpeed,
    phase: 'title',
    activeStem,
    availableStems,
    pressedLanes: Array(laneCount).fill(false),
    stems,
    songTime: 0,
    muted: false,
    loopCount: 0,
  };
}

export function resetSongRuntime(state: EngineState): EngineState {
  const stems: Record<StemId, StemRuntimeState> = {
    drums: createEmptyStemRuntime(state.song.stems.drums),
    bass: createEmptyStemRuntime(state.song.stems.bass),
    guitar: createEmptyStemRuntime(state.song.stems.guitar),
    piano: createEmptyStemRuntime(state.song.stems.piano),
    other: createEmptyStemRuntime(state.song.stems.other),
  };

  return {
    ...state,
    stems,
    pressedLanes: Array(state.laneCount).fill(false),
    songTime: 0,
    activeSince: undefined,
  };
}

export function setLaneCount(state: EngineState, laneCount: LaneCount): EngineState {
  if (state.laneCount === laneCount) return state;
  const song = laneView(state.song, laneCount);
  const runtime = state.stems[state.activeStem];
  let stems = state.stems;
  // Running sustains follow their notes into the new layout and wait for a finger.
  if (runtime.activeHolds.length > 0) {
    const laneOf = new Map(song.stems[state.activeStem].map((n) => [n.id, n.lane]));
    const activeHolds = runtime.activeHolds.map((h) => {
      const lane = laneOf.get(h.noteId) ?? 0;
      return {
        ...h,
        triggerLane: lane,
        lanes: [lane],
        lifted: true,
        liftedSec: sustainHeldSec(h, state.songTime - (state.inputOffsetSec ?? 0)),
      };
    });
    stems = { ...stems, [state.activeStem]: { ...runtime, activeHolds } };
  }
  return {
    ...state,
    song,
    stems,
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

/**
 * Advances simulation clock against live songTime (aligned to Web Audio clock).
 * Handles missed pending notes and completed holds.
 */
export function advancePlayback(
  state: EngineState,
  songTime: number
): { state: EngineState; events: EngineFeedbackEvent[] } {
  const events: EngineFeedbackEvent[] = [];
  const activeId = state.activeStem;
  const stemNotes = state.song.stems[activeId];
  const stemRuntime = state.stems[activeId];

  let nextNoteStatus = stemRuntime.noteStatus;
  let nextActiveHolds = stemRuntime.activeHolds;
  let nextDucked = stemRuntime.ducked;
  let changed = false;
  // Judging runs on the player's calibrated clock; drawing keeps the audio clock.
  const judgeTime = songTime - (state.inputOffsetSec ?? 0);

  // 1. Settle active holds: carried to the end, or left without a finger too long.
  if (nextActiveHolds.length > 0) {
    const remaining: ActiveHold[] = [];
    let holdsChanged = false;
    for (let hold of nextActiveHolds) {
      if (hold.lifted && hold.lanes.some((l) => state.pressedLanes[l])) {
        const lane = hold.lanes.find((l) => state.pressedLanes[l])!;
        hold = { ...hold, triggerLane: lane, lifted: false, regrabUntil: undefined };
        holdsChanged = true;
      } else if (hold.lifted && hold.regrabUntil === undefined) {
        hold = { ...hold, regrabUntil: judgeTime + HOLD_REGRAB_SEC };
        holdsChanged = true;
      }
      const dropped = hold.lifted && judgeTime >= Math.min(hold.regrabUntil!, hold.endTime);
      if (!dropped && (hold.lifted || judgeTime < hold.endTime)) {
        remaining.push(hold);
        continue;
      }
      if (nextNoteStatus === stemRuntime.noteStatus) {
        nextNoteStatus = { ...stemRuntime.noteStatus };
      }
      const status = dropped ? 'missed' : 'hit';
      nextNoteStatus[hold.noteId] = status;
      if (dropped) nextDucked = true;
      holdsChanged = true;
      events.push({
        type: dropped ? 'hold_fail' : 'hold_complete',
        stem: activeId,
        lanes: hold.lanes,
        songTime,
        chord: Boolean(hold.chordId),
        holdSec: hold.lengthSec,
        sustains: [{ noteId: hold.noteId, heldSec: dropped ? (hold.liftedSec ?? 0) : hold.lengthSec }],
        changedNotes: [{ id: hold.noteId, status }],
      });
    }
    if (holdsChanged) {
      nextActiveHolds = remaining;
      changed = true;
    }
  }

  // 2. Miss any pending notes that passed late window on the ACTIVE stem.
  let missedChords: Set<string> | null = null;
  for (const note of stemNotes) {
    if (nextNoteStatus[note.id] !== 'pending') continue;
    if (judgeTime > note.spotTime + HIT_WINDOW_LATE) {
      if (nextNoteStatus === stemRuntime.noteStatus) {
        nextNoteStatus = { ...stemRuntime.noteStatus };
      }
      // Notes that went by before the player could react to a switch here are not
      // mistakes: they never cut the audio and never count against the run.
      const wasPlayable =
        state.activeSince === undefined || note.spotTime >= state.activeSince + SWITCH_GRACE_SEC;
      if (note.chordId) {
        if (!missedChords) missedChords = new Set<string>();
        if (missedChords.has(note.chordId)) continue;
        missedChords.add(note.chordId);
        const members = getChordMembers(stemNotes, note);
        const lanes: number[] = [];
        const changedNotes: NoteStatusDelta[] = [];
        for (const m of members) {
          if (nextNoteStatus[m.id] === 'pending') {
            nextNoteStatus[m.id] = 'missed';
            lanes.push(getEffectiveLane(m.lane, state.laneCount, state.song.nativeLaneCount));
            changedNotes.push({ id: m.id, status: 'missed' });
          }
        }
        if (wasPlayable) nextDucked = true;
        changed = true;
        events.push({
          type: 'miss',
          stem: activeId,
          lanes: Array.from(new Set(lanes)),
          songTime,
          chord: true,
          timingDelta: judgeTime - note.spotTime,
          noteTime: note.spotTime,
          stale: !wasPlayable,
          changedNotes,
        });
      } else {
        nextNoteStatus[note.id] = 'missed';
        if (wasPlayable) nextDucked = true;
        changed = true;
        events.push({
          type: 'miss',
          stem: activeId,
          lanes: [getEffectiveLane(note.lane, state.laneCount, state.song.nativeLaneCount)],
          songTime,
          chord: false,
          timingDelta: judgeTime - note.spotTime,
          noteTime: note.spotTime,
          stale: !wasPlayable,
          changedNotes: [{ id: note.id, status: 'missed' }],
        });
      }
    }
  }

  if (!changed && songTime === state.songTime) {
    return { state, events };
  }

  const nextStemRuntime: StemRuntimeState = changed
    ? {
        ducked: nextDucked,
        noteStatus: nextNoteStatus,
        activeHolds: nextActiveHolds,
      }
    : stemRuntime;

  return {
    state: {
      ...state,
      songTime,
      stems: changed ? { ...state.stems, [activeId]: nextStemRuntime } : state.stems,
    },
    events,
  };
}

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
      getEffectiveLane(note.lane, state.laneCount, state.song.nativeLaneCount) === lane
    );
  });
}

/**
 * Whole-column press handler (game-rules.md):
 * - Press anywhere in lane; timing decides.
 * - Chords: pressing ANY member triggers the entire chord at this press's timing.
 * - A tap with no note to hit is a bad strum: it cuts the part (see isOverstrum).
 * - One hit brings a cut part straight back.
 */
export function handleLanePress(
  state: EngineState,
  lane: number,
  songTime: number
): { state: EngineState; events: EngineFeedbackEvent[] } {
  if (lane < 0 || lane >= state.laneCount) {
    return { state, events: [] };
  }

  const pressedLanes = state.pressedLanes.slice();
  pressedLanes[lane] = true;

  if (state.phase !== 'playing') {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const activeId = state.activeStem;
  const stemNotes = state.song.stems[activeId];
  const stemRuntime = state.stems[activeId];

  // Notes are taken in order: the oldest pending one in this lane's window, unless
  // it is already well late and a newer one is dead on (the player skipped it).
  const judgeTime = songTime - (state.inputOffsetSec ?? 0);
  let oldest: ChartNote | null = null;
  let closest: ChartNote | null = null;
  let closestDist = Infinity;

  for (const note of stemNotes) {
    if (stemRuntime.noteStatus[note.id] !== 'pending') continue;
    const effLane = getEffectiveLane(note.lane, state.laneCount, state.song.nativeLaneCount);
    if (effLane !== lane) continue;

    const delta = judgeTime - note.spotTime;
    if (delta < -HIT_WINDOW_EARLY || delta > HIT_WINDOW_LATE) continue;
    if (!oldest || note.spotTime < oldest.spotTime) oldest = note;
    const absDelta = Math.abs(delta);
    if (absDelta < closestDist) {
      closestDist = absDelta;
      closest = note;
    }
  }
  const bestNote =
    oldest && closestDist <= DEAD_ON_SEC && judgeTime - oldest.spotTime > STALE_LATE_SEC ? closest : oldest;

  if (!bestNote) {
    const overstrum = isOverstrum(state, lane, judgeTime);
    return {
      state: {
        ...state,
        pressedLanes,
        stems: overstrum
          ? { ...state.stems, [activeId]: { ...stemRuntime, ducked: true } }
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

  // Trigger full chord group if chordId is present (Rule 3). Notes on the same
  // beat line that share an on-screen lane (5 lanes shown as 4) are one target too.
  const members = [...getChordMembers(stemNotes, bestNote)];
  const stackedTime = bestNote.spotTime;
  for (const note of stemNotes) {
    if (Math.abs(note.spotTime - stackedTime) > 0.005 || members.includes(note)) continue;
    if (getEffectiveLane(note.lane, state.laneCount, state.song.nativeLaneCount) !== lane) continue;
    for (const m of getChordMembers(stemNotes, note)) if (!members.includes(m)) members.push(m);
  }
  const nextNoteStatus = { ...stemRuntime.noteStatus };
  const nextActiveHolds = stemRuntime.activeHolds.slice();
  const hitLanes: number[] = [];
  const changedNotes: NoteStatusDelta[] = [];
  let startedHold = false;
  const chordLanes = Array.from(
    new Set(members.map((m) => getEffectiveLane(m.lane, state.laneCount, state.song.nativeLaneCount)))
  );

  for (const m of members) {
    if (nextNoteStatus[m.id] !== 'pending') continue;
    const effLane = getEffectiveLane(m.lane, state.laneCount, state.song.nativeLaneCount);
    hitLanes.push(effLane);

    if (m.type === 'hold' && m.length > 0) {
      nextNoteStatus[m.id] = 'holding';
      nextActiveHolds.push({
        noteId: m.id,
        chordId: m.chordId,
        endTime: m.spotTime + m.length,
        triggerLane: lane,
        lengthSec: m.length,
        lanes: m.chordId ? chordLanes : [effLane],
      });
      changedNotes.push({ id: m.id, status: 'holding' });
      startedHold = true;
    } else {
      nextNoteStatus[m.id] = 'hit';
      changedNotes.push({ id: m.id, status: 'hit' });
    }
  }

  // Guitar Hero recovery: a single hit restores the part at once.
  const nextStems: Record<StemId, StemRuntimeState> = {
    ...state.stems,
    [activeId]: {
      ducked: false,
      noteStatus: nextNoteStatus,
      activeHolds: nextActiveHolds,
    },
  };

  return {
    state: {
      ...state,
      pressedLanes,
      stems: nextStems,
    },
    events: [
      {
        type: startedHold ? 'hold_start' : 'hit',
        stem: activeId,
        lanes: Array.from(new Set(hitLanes)),
        songTime,
        chord: new Set(hitLanes).size > 1,
        timingDelta: judgeTime - bestNote.spotTime,
        noteTime: bestNote.spotTime,
        changedNotes,
      },
    ],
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
): { state: EngineState; events: EngineFeedbackEvent[] } {
  if (lane < 0 || lane >= state.laneCount) {
    return { state, events: [] };
  }

  const pressedLanes = state.pressedLanes.slice();
  pressedLanes[lane] = false;

  if (state.phase !== 'playing') {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const activeId = state.activeStem;
  const stemRuntime = state.stems[activeId];
  if (!stemRuntime.activeHolds.some((h) => h.triggerLane === lane && !h.lifted)) {
    return { state: { ...state, pressedLanes }, events: [] };
  }

  const judgeTime = songTime - (state.inputOffsetSec ?? 0);
  const remaining: ActiveHold[] = [];
  const nextNoteStatus = { ...stemRuntime.noteStatus };
  let nextDucked = stemRuntime.ducked;
  const carried: ActiveHold[] = [];
  const dropped: ActiveHold[] = [];

  for (const hold of stemRuntime.activeHolds) {
    if (hold.triggerLane !== lane || hold.lifted) {
      remaining.push(hold);
      continue;
    }
    const spare = hold.lanes.find((l) => pressedLanes[l]);
    if (isCarried(hold, judgeTime)) {
      nextNoteStatus[hold.noteId] = 'hit';
      carried.push(hold);
    } else if (spare !== undefined) {
      remaining.push({ ...hold, triggerLane: spare });
    } else {
      nextNoteStatus[hold.noteId] = 'missed';
      nextDucked = true;
      dropped.push(hold);
    }
  }

  const report = (type: 'hold_complete' | 'hold_fail', holds: ActiveHold[]): EngineFeedbackEvent => ({
    type,
    stem: activeId,
    lanes: Array.from(new Set(holds.flatMap((h) => h.lanes))),
    songTime,
    chord: holds.some((h) => Boolean(h.chordId)),
    holdSec: holds.reduce((sum, h) => sum + h.lengthSec, 0),
    sustains: holds.map((h) => ({
      noteId: h.noteId,
      heldSec: type === 'hold_complete' ? h.lengthSec : sustainHeldSec(h, judgeTime),
    })),
    changedNotes: holds.map((h) => ({
      id: h.noteId,
      status: type === 'hold_complete' ? 'hit' : 'missed',
    })),
  });

  const events: EngineFeedbackEvent[] = [];
  if (carried.length > 0) events.push(report('hold_complete', carried));
  if (dropped.length > 0) events.push(report('hold_fail', dropped));

  return {
    state: {
      ...state,
      pressedLanes,
      stems: {
        ...state.stems,
        [activeId]: {
          ducked: nextDucked,
          noteStatus: nextNoteStatus,
          activeHolds: remaining,
        },
      },
    },
    events,
  };
}

/**
 * Instant stem switch (game-rules.md):
 * - No queue; switches immediately if the target stem has a highway.
 * - Switching mid-hold ends the sustain there; the points carried so far are kept.
 */
export function switchStem(
  state: EngineState,
  targetStem: StemId
): { state: EngineState; events: EngineFeedbackEvent[] } {
  if (targetStem === state.activeStem) {
    return { state, events: [] };
  }
  if (!state.availableStems.includes(targetStem)) {
    return { state, events: [] };
  }

  const events: EngineFeedbackEvent[] = [];
  const prevId = state.activeStem;
  const prevRuntime = state.stems[prevId];
  let nextStems = state.stems;

  if (prevRuntime.activeHolds.length > 0) {
    const nextNoteStatus = { ...prevRuntime.noteStatus };
    const abandonedLanes: number[] = [];
    const failedNotes: NoteStatusDelta[] = [];
    for (const hold of prevRuntime.activeHolds) {
      nextNoteStatus[hold.noteId] = 'missed';
      abandonedLanes.push(hold.triggerLane);
      failedNotes.push({ id: hold.noteId, status: 'missed' });
    }
    nextStems = {
      ...state.stems,
      [prevId]: { ducked: false, noteStatus: nextNoteStatus, activeHolds: [] },
    };
    events.push({
      type: 'hold_fail',
      stem: prevId,
      lanes: Array.from(new Set(abandonedLanes)),
      songTime: state.songTime,
      chord: false,
      holdSec: prevRuntime.activeHolds.reduce((sum, h) => sum + h.lengthSec, 0),
      sustains: prevRuntime.activeHolds.map((h) => ({
        noteId: h.noteId,
        heldSec: sustainHeldSec(h, state.songTime - (state.inputOffsetSec ?? 0)),
      })),
      changedNotes: failedNotes,
      bySwitch: true,
    });
  }

  // Only the part you are playing can be cut out; the one you leave rejoins the band.
  if (nextStems[prevId].ducked) {
    nextStems = { ...nextStems, [prevId]: { ...nextStems[prevId], ducked: false } };
  }

  events.push({
    type: 'switch',
    stem: targetStem,
    lanes: [],
    songTime: state.songTime,
    chord: false,
  });

  return {
    state: {
      ...state,
      activeStem: targetStem,
      activeSince: state.songTime,
      stems: nextStems,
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
  const stems = waiting
    ? {
        ...state.stems,
        [state.activeStem]: {
          ...runtime,
          activeHolds: runtime.activeHolds.map((h) =>
            loose(h)
              ? { ...h, lifted: true, liftedSec: sustainHeldSec(h, judgeTime), regrabUntil: undefined }
              : { ...h, regrabUntil: undefined }
          ),
        },
      }
    : state.stems;
  return {
    ...state,
    stems,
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
  const activeRuntime = state.stems[activeId];
  let nextStems = state.stems;

  if (activeRuntime.activeHolds.length > 0) {
    const nextNoteStatus = { ...activeRuntime.noteStatus };
    for (const hold of activeRuntime.activeHolds) {
      if (nextNoteStatus[hold.noteId] === 'holding') {
        nextNoteStatus[hold.noteId] = hold.lifted ? 'missed' : 'hit';
      }
    }
    nextStems = {
      ...state.stems,
      [activeId]: {
        ...activeRuntime,
        noteStatus: nextNoteStatus,
        activeHolds: [],
      },
    };
  }

  return {
    ...state,
    phase: 'ended',
    songTime: state.song.duration,
    pressedLanes: Array(state.laneCount).fill(false),
    stems: nextStems,
  };
}

/**
 * Computes per-stem missed hit counts across every stem present in the track.
 */
export function computeSongSummary(state: EngineState): SongSummary {
  let totalNotes = 0;
  let totalHit = 0;
  let totalMissed = 0;
  const stems: StemMissSummary[] = state.availableStems.map((stem) => {
    const notes = state.song.stems[stem];
    const statusMap = state.stems[stem].noteStatus;
    let hit = 0;
    let missed = 0;
    for (const n of notes) {
      const st = statusMap[n.id];
      if (st === 'hit') hit += 1;
      else if (st === 'missed') missed += 1;
    }
    totalNotes += notes.length;
    totalHit += hit;
    totalMissed += missed;
    return {
      stem,
      total: notes.length,
      hit,
      missed,
    };
  });

  return { stems, totalNotes, totalHit, totalMissed };
}

