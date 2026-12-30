/**
 * Priority-first, interval-aware, order-preserving lane collision resolver
 * (charting-rules.md §3.5 & §3.6):
 * - Strongest candidates claim their mapped lanes first (normal flow = exact bands).
 * - Equal-strength simultaneous notes spread left-to-right in ascending pitch order.
 * - A weaker note overlapping a note or hold tail within `collisionGapMs` on its
 *   lane (tap+tap, hold+tap, tap+hold, or hold+hold) is, in order:
 *   1) dropped at once if it collides on the same beat line (preserves band mapping);
 *   2) otherwise nudged, order-preserving, into the nearest free lane;
 *   3) else, if it is a hold whose *tail* alone hits later notes, trimmed back;
 *   4) dropped only as the final resort.
 */
import { trimHoldTail } from './holds';
import { compareStrengthOnly } from './priority';
import type { CandidateNote, SnapSpot } from './types';

/** The notes that have claimed a lane so far. */
interface Board {
  lanes: CandidateNote[][];
  all: CandidateNote[];
  gapSec: number;
}

function endTime(n: CandidateNote): number {
  return n.spotTime + (n.type === 'hold' ? n.length : 0);
}

/** Interval overlap including the safety gap. */
function overlaps(a: CandidateNote, b: CandidateNote, gapSec: number): boolean {
  return a.spotTime < endTime(b) + gapSec - 1e-6 && b.spotTime < endTime(a) + gapSec - 1e-6;
}

function sameSpot(a: CandidateNote, b: CandidateNote): boolean {
  return Math.abs(a.spotTime - b.spotTime) <= 0.005;
}

function conflictsInLane(board: Board, lane: number, note: CandidateNote): CandidateNote[] {
  return board.lanes[lane].filter((other) => overlaps(note, other, board.gapSec));
}

/** Would `lane` keep lower pitches left of higher ones among overlapping notes? */
function keepsPitchOrder(
  lane: number,
  note: CandidateNote,
  others: readonly CandidateNote[],
): boolean {
  return others.every((other) => {
    if (note.pitchOrClass < other.pitchOrClass) return lane < other.lane;
    if (note.pitchOrClass > other.pitchOrClass) return lane > other.lane;
    return true;
  });
}

/** `lane` is empty around the note and pitch order holds against the whole board. */
function isFreeAndOrdered(board: Board, lane: number, note: CandidateNote): boolean {
  if (conflictsInLane(board, lane, note).length > 0) return false;
  const overlapping = board.all.filter((other) => overlaps(note, other, board.gapSec));
  return keepsPitchOrder(lane, note, overlapping);
}

function claim(board: Board, note: CandidateNote): void {
  board.lanes[note.lane].push(note);
  board.all.push(note);
}

/** Strongest first; equal-strength notes on one spot sort by ascending pitch. */
function placementOrder(candidates: readonly CandidateNote[]): CandidateNote[] {
  return [...candidates].sort((a, b) => {
    const strength = compareStrengthOnly(a, b);
    if (strength !== 0) return strength;
    if (sameSpot(a, b) && a.pitchOrClass !== b.pitchOrClass) {
      return a.pitchOrClass - b.pitchOrClass;
    }
    return a.rawOnset - b.rawOnset || a.rawOrder - b.rawOrder;
  });
}

/**
 * Two equal notes mapped to the rightmost lane: place the higher pitch first so
 * it anchors rightmost and the lower one nudges left. Reorders in place.
 */
function reverseRightEdgeTies(ordered: CandidateNote[], laneCount: number): void {
  const isTie = (a: CandidateNote, b: CandidateNote) =>
    compareStrengthOnly(a, b) === 0 && sameSpot(a, b);
  const lastLane = laneCount - 1;

  for (let i = 0; i + 1 < ordered.length; i++) {
    const first = ordered[i];
    const second = ordered[i + 1];
    if (!isTie(first, second) || first.lane !== lastLane || second.lane !== lastLane) continue;

    let end = i;
    while (end + 1 < ordered.length && isTie(ordered[i], ordered[end + 1])) end++;
    ordered.splice(i, end - i + 1, ...ordered.slice(i, end + 1).reverse());
    i = end;
  }
}

/** Free lanes are searched outwards, towards the side the note's pitch belongs on. */
function nudgeTargets(
  note: CandidateNote,
  conflicts: readonly CandidateNote[],
  laneCount: number,
): number[] {
  const lower = conflicts.some((o) => note.pitchOrClass < o.pitchOrClass);
  const higher = conflicts.some((o) => note.pitchOrClass > o.pitchOrClass);
  const leftFirst = lower && !higher;

  const targets: number[] = [];
  for (let d = 1; d < laneCount; d++) {
    const offsets = leftFirst ? [-d, d] : [d, -d];
    for (const offset of offsets) {
      const lane = note.lane + offset;
      if (lane >= 0 && lane < laneCount) targets.push(lane);
    }
  }
  return targets;
}

function findNudgeLane(
  board: Board,
  note: CandidateNote,
  conflicts: readonly CandidateNote[],
): number | undefined {
  const targets = nudgeTargets(note, conflicts, board.lanes.length);
  return (
    targets.find((lane) => isFreeAndOrdered(board, lane, note)) ??
    // Order across *all* overlapping notes blocked every free lane: settle for
    // order against the notes it directly collided with.
    targets.find(
      (lane) =>
        conflictsInLane(board, lane, note).length === 0 && keepsPitchOrder(lane, note, conflicts),
    )
  );
}

/**
 * For a hold whose onset is clear and only its tail runs into later notes:
 * the same hold trimmed back onto the grid, or null if that does not work.
 */
function trimToFit(
  board: Board,
  note: CandidateNote,
  conflicts: readonly CandidateNote[],
  spots: readonly SnapSpot[],
  minHoldSec: number,
): CandidateNote | null {
  if (note.type !== 'hold' || note.length <= 0 || conflicts.length === 0) return null;
  const { gapSec } = board;
  if (conflicts.some((o) => o.spotTime < note.spotTime + gapSec - 1e-6)) return null;

  const nextStart = Math.min(...conflicts.map((o) => o.spotTime));
  const length = trimHoldTail(spots, note.spotTime, nextStart - gapSec, minHoldSec);
  if (length === null) return null;

  const trimmed: CandidateNote = { ...note, length };
  return isFreeAndOrdered(board, trimmed.lane, trimmed) ? trimmed : null;
}

export function resolveLaneCollisions(
  candidates: readonly CandidateNote[],
  laneCount: number,
  collisionGapMs: number,
  spots: readonly SnapSpot[],
  holdMinMs: number,
): CandidateNote[] {
  const board: Board = {
    lanes: Array.from({ length: laneCount }, () => []),
    all: [],
    gapSec: collisionGapMs / 1000,
  };
  const ordered = placementOrder(candidates);
  reverseRightEdgeTies(ordered, laneCount);

  for (const note of ordered) {
    if (isFreeAndOrdered(board, note.lane, note)) {
      claim(board, note);
      continue;
    }

    // Same lane and same beat line: drop the weaker note rather than shift it
    // onto a neighbor lane belonging to a different pitch/drum band.
    const conflicts = conflictsInLane(board, note.lane, note);
    if (conflicts.some((o) => sameSpot(o, note))) continue;

    const lane = findNudgeLane(board, note, conflicts);
    if (lane !== undefined) {
      claim(board, { ...note, lane });
      continue;
    }

    const trimmed = trimToFit(board, note, conflicts, spots, holdMinMs / 1000);
    if (trimmed) claim(board, trimmed);
  }
  return board.all;
}
