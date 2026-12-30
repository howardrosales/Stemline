/**
 * Two musical continuity signals read from the snapped stem candidates, so that
 * density trimming keeps grooves and riffs intact.
 */
import { clusterByOnset } from './priority';
import type { CandidateNote, OnsetCluster } from './types';

/** Position of a strike measured in beats. */
function beatPosition(cluster: OnsetCluster): number {
  return cluster.beatIndex + cluster.subIndex / 4;
}

/**
 * Riff phrases: steady runs of 3+ strikes (step gaps of a 16th to about a beat)
 * so steady riffs are prioritized and not broken mid-phrase. Mutates `riffScore`.
 */
function scoreRiffs(clusters: readonly OnsetCluster[]): void {
  let runStart = 0;
  for (let i = 1; i <= clusters.length; i++) {
    if (i < clusters.length) {
      const gap = beatPosition(clusters[i]) - beatPosition(clusters[i - 1]);
      if (gap >= 0.24 && gap <= 1.05) continue;
    }
    const runLength = i - runStart;
    if (runLength >= 3) {
      const score = Math.min(8, runLength);
      for (const cluster of clusters.slice(runStart, i)) {
        for (const note of cluster.notes) note.riffScore = Math.max(note.riffScore, score);
      }
    }
    runStart = i;
  }
}

/** The set of slots struck in each (non-pickup) bar, in bar order. */
function barSignatures(clusters: readonly OnsetCluster[]): Array<[number, Set<number>]> {
  const byBar = new Map<number, Set<number>>();
  for (const { groupIndex, barSlot } of clusters) {
    if (groupIndex < 0) continue;
    const slots = byBar.get(groupIndex);
    if (slots) slots.add(barSlot);
    else byBar.set(groupIndex, new Set([barSlot]));
  }
  return [...byBar].sort(([a], [b]) => a - b);
}

/**
 * For each slot of one bar: the weighted share of similar bars that strike it
 * too. Empty when no other bar is similar.
 */
function slotAffinity(
  bar: number,
  slots: ReadonlySet<number>,
  bars: ReadonlyArray<[number, Set<number>]>,
): Map<number, number> {
  const matches = new Map<number, number>();
  let totalWeight = 0;

  for (const [other, otherSlots] of bars) {
    if (other === bar) continue;
    let shared = 0;
    for (const s of slots) if (otherSlots.has(s)) shared++;
    const union = slots.size + otherSlots.size - shared;
    const jaccard = union > 0 ? shared / union : 0;
    if (jaccard < 0.5 || shared < 2) continue;

    // Nearby repeats lock the rhythm more than far-off chorus echoes.
    const weight = jaccard * (Math.abs(bar - other) <= 4 ? 1.0 : 0.45);
    totalWeight += weight;
    for (const s of slots) {
      if (otherSlots.has(s)) matches.set(s, (matches.get(s) ?? 0) + weight);
    }
  }

  const affinity = new Map<number, number>();
  if (totalWeight > 0) {
    for (const s of slots) {
      affinity.set(s, Number(((matches.get(s) ?? 0) / totalWeight).toFixed(3)));
    }
  }
  return affinity;
}

/** Sets `riffScore` and `repeatRhythmWeight` on the candidates. Mutates. */
export function annotateRiffsAndGroupRepeats(candidates: readonly CandidateNote[]): void {
  const clusters = clusterByOnset(candidates);
  if (clusters.length === 0) return;

  scoreRiffs(clusters);

  // Repeated grooves keep identical rhythmic skeletons under density trimming.
  const bars = barSignatures(clusters);
  const affinityByBar = new Map(bars.map(([bar, slots]) => [bar, slotAffinity(bar, slots, bars)]));
  for (const c of candidates) {
    if (c.groupIndex >= 0) {
      c.repeatRhythmWeight = affinityByBar.get(c.groupIndex)?.get(c.barSlot) ?? 0;
    }
  }
}
