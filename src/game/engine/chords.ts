/** Chord bars: grouping simultaneous notes so two thumbs can always play them. */
import { ChartNote } from '../types';

/**
 * Groups simultaneous notes by chordId, returning effective lanes for each member.
 */
export function getChordMembers(notes: readonly ChartNote[], target: ChartNote): ChartNote[] {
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

/** Indices of notes that share an onset, measured from each cluster's first note. */
function clusterByOnset(notes: readonly ChartNote[], toleranceSec: number): number[][] {
  const clusters: number[][] = [];
  for (let i = 0; i < notes.length; i++) {
    const match = clusters.find(
      (c) => Math.abs(notes[c[0]].spotTime - notes[i].spotTime) <= toleranceSec
    );
    if (match) match.push(i);
    else clusters.push([i]);
  }
  return clusters;
}

/** A note's touch group: its chord bar, or itself while ungrouped. */
function groupKey(notes: readonly ChartNote[], index: number): string {
  return notes[index].chordId ?? `__single_${index}`;
}

function countGroups(notes: readonly ChartNote[], indices: readonly number[]): number {
  return new Set(indices.map((i) => groupKey(notes, i))).size;
}

/** The two neighbouring notes in different groups with the smallest lane gap. */
function findClosestPair(
  notes: readonly ChartNote[],
  indices: readonly number[]
): [number, number] | null {
  let bestPair: [number, number] | null = null;
  let bestGap = Infinity;
  for (let i = 0; i < indices.length - 1; i++) {
    const a = indices[i];
    const b = indices[i + 1];
    if (groupKey(notes, a) === groupKey(notes, b)) continue;
    const gap = Math.abs(notes[b].lane - notes[a].lane);
    if (gap < bestGap) {
      bestGap = gap;
      bestPair = [a, b];
    }
  }
  return bestPair;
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
  let autoSeq = 0;

  for (const indices of clusterByOnset(result, toleranceSec)) {
    // Start fresh: only the groups made below survive.
    for (const i of indices) delete result[i].chordId;
    if (indices.length <= maxGroups) continue;

    // Sort indices left-to-right by lane so adjacent notes merge naturally.
    indices.sort((a, b) => result[a].lane - result[b].lane);

    while (countGroups(result, indices) > maxGroups) {
      const pair = findClosestPair(result, indices);
      if (!pair) break;

      const [a, b] = pair;
      const oldA = result[a].chordId;
      const oldB = result[b].chordId;
      const mergedId = oldA ?? oldB ?? `grp_${result[a].stem}_${++autoSeq}`;
      for (const i of indices) {
        const { chordId } = result[i];
        const inPair = i === a || i === b;
        if (inPair || (oldA && chordId === oldA) || (oldB && chordId === oldB)) {
          result[i].chordId = mergedId;
        }
      }
    }
  }

  return result;
}
