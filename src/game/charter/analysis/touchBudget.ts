/**
 * The mobile two-thumb budget across *all instants in time*, not just identical
 * onsets: staggered holds on different lanes, taps arriving while 2 holds are
 * active, and chords arriving during 1+ active holds.
 *
 * Resolution, dropping being the last resort:
 * 1) Trim an active hold group's tail back onto the grid (preferring a hold that
 *    stays >= holdMinMs; weakest first, then oldest first).
 * 2) If no active hold can stay >= holdMinMs, drop either the whole hold group
 *    or the weakest incoming group (see the comparison in `freeThumbs`).
 */
import type { ChartNote } from '../../types';
import type { ChartConfig } from './config';
import { trimHoldTail } from './holds';
import { comparePriorityDesc, compareStrengthOnly } from './priority';
import type { CandidateNote, SnapSpot } from './types';

/** Notes that take one thumb: a single note, or all members of one chord bar. */
interface TouchGroup {
  startTime: number;
  endTime: number;
  notes: ChartNote[];
  representative: CandidateNote;
  isHold: boolean;
}

interface Budget {
  spots: readonly SnapSpot[];
  maxTouchGroups: number;
  gapSec: number;
  minHoldSec: number;
  active: TouchGroup[];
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

function toTouchGroups(
  cluster: readonly ChartNote[],
  candidateById: ReadonlyMap<string, CandidateNote>,
): TouchGroup[] {
  const byThumb = new Map<string, ChartNote[]>();
  for (const n of cluster) {
    const key = n.chordId ?? `__single_${n.id}`;
    const members = byThumb.get(key);
    if (members) members.push(n);
    else byThumb.set(key, [n]);
  }

  const startTime = cluster[0].spotTime;
  return [...byThumb.values()].map((members) => ({
    startTime,
    endTime: Math.max(...members.map((m) => m.spotTime + (m.type === 'hold' ? m.length : 0))),
    notes: members,
    representative: members
      .map((m) => candidateById.get(m.id)!)
      .reduce((a, b) => (comparePriorityDesc(b, a) < 0 ? b : a)),
    isHold: members.some((m) => m.type === 'hold' && m.length > 0),
  }));
}

function weakestIndex(groups: readonly TouchGroup[]): number {
  let weakest = 0;
  for (let i = 1; i < groups.length; i++) {
    if (comparePriorityDesc(groups[weakest].representative, groups[i].representative) < 0) {
      weakest = i;
    }
  }
  return weakest;
}

function dropGroup(budget: Budget, groups: TouchGroup[], index: number): void {
  const [dropped] = groups.splice(index, 1);
  for (const n of dropped.notes) budget.droppedIds.add(n.id);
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
    const strength = compareStrengthOnly(best.representative, cur.representative);
    if (strength < 0 || (strength === 0 && cur.startTime < best.startTime)) index = i;
  }
  return { index, canStayHold: trimmable.length > 0 };
}

/** Cuts every member's tail to end before `onsetTime`; a member too short to hold is dropped. */
function trimHoldGroup(budget: Budget, index: number, onsetTime: number): void {
  const { spots, gapSec, minHoldSec, droppedIds } = budget;
  const maxEnd = onsetTime - gapSec;
  for (const m of budget.active[index].notes) {
    if (m.type !== 'hold' || m.length <= 0) continue;
    if (m.spotTime + m.length <= maxEnd + 1e-6) continue;

    const length = trimHoldTail(spots, m.spotTime, maxEnd, minHoldSec);
    // Cannot stay a hold: drop it rather than turn it into an unexpected tap.
    if (length === null) droppedIds.add(m.id);
    else m.length = length;
  }
  budget.active.splice(index, 1);
}

/** Frees thumbs until active holds plus `incoming` fit the budget. */
function freeThumbs(budget: Budget, incoming: TouchGroup[], onsetTime: number): void {
  const { active, maxTouchGroups } = budget;
  while (active.length + incoming.length > maxTouchGroups && active.length > 0) {
    const { index, canStayHold } = pickVictim(budget, onsetTime);
    if (canStayHold) {
      trimHoldGroup(budget, index, onsetTime);
      continue;
    }
    const weakest = weakestIndex(incoming);
    const hold = active[index].representative;
    if (comparePriorityDesc(hold, incoming[weakest].representative) < 0) {
      dropGroup(budget, incoming, weakest);
    } else {
      dropGroup(budget, active, index);
    }
  }
}

/**
 * With one thumb on a sustain, the other takes everything that arrives as one
 * bar (`twoThumbs.ts` draws it), and the bar may lie over the held lane. So the
 * sustain is not cut for that, as long as one incoming lane is clear of it and
 * no new sustain would start on top of it.
 */
function shareFreeThumb(budget: Budget, incoming: TouchGroup[], onsetTime: number): void {
  const [hold, ...more] = budget.active;
  if (!hold || more.length || incoming.length < 2 || hold.endTime <= onsetTime + 1e-3) return;
  const held = new Set(hold.notes.filter((n) => n.type === 'hold').map((n) => n.lane));
  const notes = incoming.flatMap((g) => g.notes);
  if (notes.every((n) => held.has(n.lane)) || notes.some((n) => n.type === 'hold' && held.has(n.lane))) return;
  incoming.splice(0, incoming.length, {
    startTime: onsetTime,
    endTime: Math.max(...incoming.map((g) => g.endTime)),
    notes,
    representative: incoming.map((g) => g.representative).reduce((a, b) => (comparePriorityDesc(b, a) < 0 ? b : a)),
    isHold: incoming.some((g) => g.isHold),
  });
}

export function enforceActiveTouchBudget(
  notes: ChartNote[],
  candidateById: ReadonlyMap<string, CandidateNote>,
  spots: readonly SnapSpot[],
  config: ChartConfig,
): ChartNote[] {
  const { maxTouchGroups } = config;
  if (notes.length === 0 || maxTouchGroups < 1) return notes;

  const budget: Budget = {
    spots,
    maxTouchGroups,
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

    const incoming = toTouchGroups(cluster, candidateById);
    // Safety guard: one instant never asks for more thumbs than there are.
    while (incoming.length > maxTouchGroups) {
      dropGroup(budget, incoming, weakestIndex(incoming));
    }
    shareFreeThumb(budget, incoming, onsetTime);
    freeThumbs(budget, incoming, onsetTime);
    budget.active.push(...incoming.filter((g) => g.isHold));
  }

  return working.filter((n) => !budget.droppedIds.has(n.id));
}
