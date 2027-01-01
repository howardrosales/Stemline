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

/** Every way to cut `count` notes, in lane order, into `parts` neighbouring runs (cut positions). */
function cutsFor(count: number, parts: number, from = 1): number[][] {
  if (parts <= 1) return [[]];
  const out: number[][] = [];
  for (let cut = from; cut <= count - parts + 1; cut++) {
    for (const rest of cutsFor(count, parts - 1, cut + 1)) out.push([cut, ...rest]);
  }
  return out;
}

/**
 * How awkward one grouping is, most important first (lower is better):
 *   1. a lane shared by two bars (two thumbs on one spot),
 *   2. thumbs tied down by a sustain: holds belong together, so one stays free,
 *   3. the widest bar: it should read as one hand shape,
 *   4. the biggest bar: share the notes evenly,
 *   5. cut at the widest gap, where the voicing itself splits,
 *   6. the top voice (the melody) stands as freely as it can.
 * `line` is in lane order.
 */
function awkwardness(line: readonly ChartNote[], cuts: readonly number[]): number[] {
  const edges = [0, ...cuts, line.length];
  let holding = 0;
  let span = 0;
  let size = 0;
  for (let g = 0; g + 1 < edges.length; g++) {
    const bar = line.slice(edges[g], edges[g + 1]);
    if (bar.some((n) => n.type === 'hold' && n.length > 0)) holding++;
    span = Math.max(span, bar[bar.length - 1].lane - bar[0].lane);
    size = Math.max(size, bar.length);
  }
  const gaps = cuts.map((c) => line[c].lane - line[c - 1].lane);
  const top = line.length - edges[edges.length - 2];
  return [gaps.filter((g) => g === 0).length, holding, span, size, -Math.min(...gaps), top];
}

const lessAwkward = (a: readonly number[], b: readonly number[]) => {
  const i = a.findIndex((v, k) => v !== b[k]);
  return i >= 0 && a[i] < b[i];
};

/**
 * Ensures no onset ever requires more than `maxGroups` simultaneous independent
 * touches (default 2 for two-thumb mobile play):
 * - 1 or 2 simultaneous notes stay ungrouped (no connecting bar) since mobile
 *   handles them directly with two thumbs.
 * - 3+ simultaneous notes are cut into `maxGroups` bars of lane neighbours,
 *   choosing the cut that is easiest to play (`awkwardness`).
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

    indices.sort((a, b) => result[a].lane - result[b].lane);
    const line = indices.map((i) => result[i]);

    let best: number[] = [];
    let bestScore: number[] | null = null;
    for (const cuts of cutsFor(line.length, maxGroups)) {
      const score = awkwardness(line, cuts);
      if (!bestScore || lessAwkward(score, bestScore)) {
        best = cuts;
        bestScore = score;
      }
    }

    const edges = [0, ...best, line.length];
    for (let g = 0; g + 1 < edges.length; g++) {
      if (edges[g + 1] - edges[g] < 2) continue;
      const chordId = `grp_${line[0].stem}_${++autoSeq}`;
      for (const note of line.slice(edges[g], edges[g + 1])) note.chordId = chordId;
    }
  }

  return result;
}
