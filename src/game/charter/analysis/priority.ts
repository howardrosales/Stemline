/** Which note wins when two compete, and how notes group into strikes. */
import type { CandidateNote, OnsetCluster, SubIndex } from './types';

function spotMetricValue(subIndex: SubIndex): number {
  if (subIndex === 0) return 3;
  if (subIndex === 2) return 2;
  return 1;
}

/**
 * Priority score comparator (charting-rules.md §3.5 & §2.9):
 * returns < 0 when `a` is stronger than `b` (survives trimming & holds lane priority).
 * Order:
 * 1) Non-pickup > pickup
 * 2) Group position rank (downbeat > midpoint > quarters > interior)
 * 3) Within-beat spot rank (beat start > middle/offbeat line > outer lines)
 * 4) Repeat-rhythm / riff membership (grooves & steady riffs outrank stray noise)
 * 5) Stem energy on the beat, when clearly different
 * 6) Velocity (drums only; pitched stems have no strength data)
 */
export function compareStrengthOnly(a: CandidateNote, b: CandidateNote): number {
  const aPickup = a.groupIndex < 0 ? 0 : 1;
  const bPickup = b.groupIndex < 0 ? 0 : 1;
  if (aPickup !== bPickup) return bPickup - aPickup;

  if (a.groupPosStrength !== b.groupPosStrength) return b.groupPosStrength - a.groupPosStrength;

  const spotDiff = spotMetricValue(b.subIndex) - spotMetricValue(a.subIndex);
  if (spotDiff !== 0) return spotDiff;

  const repeatDiff = b.repeatRhythmWeight - a.repeatRhythmWeight;
  if (Math.abs(repeatDiff) >= 0.15) return repeatDiff;

  if (a.riffScore !== b.riffScore) return b.riffScore - a.riffScore;

  const energyDiff = b.beatEnergy - a.beatEnergy;
  if (Math.abs(energyDiff) >= 0.2) return energyDiff;

  return b.velocity - a.velocity;
}

/** Strength first, then a deterministic order for cap slicing. */
export function comparePriorityDesc(a: CandidateNote, b: CandidateNote): number {
  return compareStrengthOnly(a, b) || a.rawOnset - b.rawOnset || a.rawOrder - b.rawOrder;
}

/** Part of a riff phrase or a recurring groove, so it is there on purpose. */
export function isRiffOrRepeat(cluster: OnsetCluster): boolean {
  const note = cluster.representative;
  return note.riffScore >= 3 || note.repeatRhythmWeight >= 0.5;
}

/**
 * Groups all simultaneous notes on the same snapped spot, so 3+ note chords count
 * as 1 rhythmic strike under beat/group caps and reach the two-thumb rule intact.
 */
export function clusterByOnset(candidates: readonly CandidateNote[]): OnsetCluster[] {
  const sorted = [...candidates].sort(
    (a, b) => a.spotTime - b.spotTime || comparePriorityDesc(a, b),
  );
  const clusters: OnsetCluster[] = [];
  for (const c of sorted) {
    const prev = clusters[clusters.length - 1];
    if (prev && Math.abs(prev.spotTime - c.spotTime) <= 0.005) {
      prev.notes.push(c);
      if (comparePriorityDesc(c, prev.representative) < 0) prev.representative = c;
    } else {
      clusters.push({
        spotTime: c.spotTime,
        beatIndex: c.beatIndex,
        beatDuration: c.beatDuration,
        subIndex: c.subIndex,
        groupIndex: c.groupIndex,
        barSlot: c.barSlot,
        notes: [c],
        representative: c,
      });
    }
  }
  return clusters;
}
