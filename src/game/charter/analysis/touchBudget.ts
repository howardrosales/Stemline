/**
 * The mobile two-thumb budget across *all instants in time*, not just identical
 * onsets: staggered holds on different lanes, taps arriving while 2 holds are
 * active, and two-note
 * chords arriving during 1+ active holds.
 *
 * Resolution, dropping being the last resort:
 * 1) Trim an active hold's tail back onto the grid (preferring a hold that
 *    stays >= holdMinMs; weakest first, then oldest first).
 * 2) If no active hold can stay >= holdMinMs, drop either the hold
 *    or the weakest incoming note (see the comparison in `freeThumbs`).
 */
import type { ChartNote } from '../../types';
import type { ChartConfig } from './config';
import { trimHoldTail } from './holds';
import { comparePriorityDesc, compareStrengthOnly } from './priority';
import type { CandidateNote, SnapSpot } from './types';

/** One note under one thumb. */
interface Touch {
  startTime: number;
  endTime: number;
  note: ChartNote;
  candidate: CandidateNote;
  isHold: boolean;
}

interface Budget {
  spots: readonly SnapSpot[];
  maxTouches: number;
  gapSec: number;
  minHoldSec: number;
  active: Touch[];
  droppedIds: Set<string>;
}

/** Chronological clusters of notes starting within 5 ms of each other. */
function clusterNotesByOnset(notes: readonly ChartNote[]): ChartNote[][] {
  const clusters: ChartNote[][] = [];
  for (const n of notes) {
    const prev = clusters[clusters.length - 1];
    if (prev && Math.abs(prev[0].spotTime - n.spotTime) <= 0.005) prev.push(n);
    else clusters.push([n]);
  }
  return clusters;
}

function toTouches(
  cluster: readonly ChartNote[],
  candidateById: ReadonlyMap<string, CandidateNote>,
): Touch[] {
  return cluster.map((note) => ({
    startTime: cluster[0].spotTime,
    endTime: note.spotTime + (note.type === 'hold' ? note.length : 0),
    note,
    candidate: candidateById.get(note.id)!,
    isHold: note.type === 'hold' && note.length > 0,
  }));
}

function weakestIndex(touches: readonly Touch[]): number {
  let weakest = 0;
  for (let i = 1; i < touches.length; i++) {
    if (comparePriorityDesc(touches[weakest].candidate, touches[i].candidate) < 0) {
      weakest = i;
    }
  }
  return weakest;
}

function drop(budget: Budget, touches: Touch[], index: number): void {
  const [dropped] = touches.splice(index, 1);
  budget.droppedIds.add(dropped.note.id);
}

/**
 * The active hold to let go of: among those that can be trimmed (else all of
 * them), the weakest; on ties, the earliest started.
 */
function pickVictim(budget: Budget, onsetTime: number): { index: number; canStayHold: boolean } {
  const { active, spots, gapSec, minHoldSec } = budget;
  const all = active.map((_, i) => i);
  const trimmable = all.filter(
    (i) => trimHoldTail(spots, active[i].startTime, onsetTime - gapSec, minHoldSec) !== null,
  );

  const pool = trimmable.length > 0 ? trimmable : all;
  let index = pool[0];
  for (const i of pool.slice(1)) {
    const cur = active[i];
    const best = active[index];
    const strength = compareStrengthOnly(best.candidate, cur.candidate);
    if (strength < 0 || (strength === 0 && cur.startTime < best.startTime)) index = i;
  }
  return { index, canStayHold: trimmable.length > 0 };
}

/** Cuts the tail to end before `onsetTime`; a note too short to hold is dropped. */
function trimHold(budget: Budget, index: number, onsetTime: number): void {
  const { spots, gapSec, minHoldSec, droppedIds } = budget;
  const maxEnd = onsetTime - gapSec;
  const { note } = budget.active[index];
  if (note.spotTime + note.length > maxEnd + 1e-6) {
    const length = trimHoldTail(spots, note.spotTime, maxEnd, minHoldSec);
    // Cannot stay a hold: drop it rather than turn it into an unexpected tap.
    if (length === null) droppedIds.add(note.id);
    else note.length = length;
  }
  budget.active.splice(index, 1);
}

/** Frees thumbs until active holds plus `incoming` fit the budget. */
function freeThumbs(budget: Budget, incoming: Touch[], onsetTime: number): void {
  const { active, maxTouches } = budget;
  while (active.length + incoming.length > maxTouches && active.length > 0) {
    const { index, canStayHold } = pickVictim(budget, onsetTime);
    if (canStayHold) {
      trimHold(budget, index, onsetTime);
      continue;
    }
    const weakest = weakestIndex(incoming);
    const hold = active[index].candidate;
    if (comparePriorityDesc(hold, incoming[weakest].candidate) < 0) {
      drop(budget, incoming, weakest);
    } else {
      drop(budget, active, index);
    }
  }
}

/**
 * With one thumb on a sustain, the other takes one note: the strongest one clear
 * of the held lane. So the sustain is not cut for a chord that arrives over it.
 */
function keepOneForFreeThumb(budget: Budget, incoming: Touch[], onsetTime: number): void {
  const [hold, ...more] = budget.active;
  if (!hold || more.length || incoming.length < 2 || hold.endTime <= onsetTime + 1e-3) return;
  const clear = incoming.filter((t) => t.note.lane !== hold.note.lane);
  if (clear.length === 0) return;
  const kept = clear.reduce((a, b) => (comparePriorityDesc(b.candidate, a.candidate) < 0 ? b : a));
  for (let i = incoming.length - 1; i >= 0; i--) {
    if (incoming[i] !== kept) drop(budget, incoming, i);
  }
}

export function enforceActiveTouchBudget(
  notes: ChartNote[],
  candidateById: ReadonlyMap<string, CandidateNote>,
  spots: readonly SnapSpot[],
  config: ChartConfig,
): ChartNote[] {
  const { maxTouches } = config;
  if (notes.length === 0 || maxTouches < 1) return notes;

  const budget: Budget = {
    spots,
    maxTouches,
    gapSec: config.collisionGapMs / 1000,
    minHoldSec: config.holdMinMs / 1000,
    active: [],
    droppedIds: new Set(),
  };
  // Copies, because trimming changes lengths.
  const working = notes
    .map((n) => ({ ...n }))
    .sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);

  for (const cluster of clusterNotesByOnset(working)) {
    const onsetTime = cluster[0].spotTime;
    // Retire holds whose thumb is already free with breathing room.
    budget.active = budget.active.filter((g) => !(g.endTime <= onsetTime - budget.gapSec + 1e-6));

    const incoming = toTouches(cluster, candidateById);
    // Safety guard: one instant never asks for more thumbs than there are.
    while (incoming.length > maxTouches) {
      drop(budget, incoming, weakestIndex(incoming));
    }
    keepOneForFreeThumb(budget, incoming, onsetTime);
    freeThumbs(budget, incoming, onsetTime);
    budget.active.push(...incoming.filter((g) => g.isHold));
  }

  return working.filter((n) => !budget.droppedIds.has(n.id));
}
