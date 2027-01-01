/**
 * Thins strikes down to what two thumbs can play, in trim order:
 * stray 16ths -> minimum spacing -> per-beat cap -> per-bar budget.
 */
import { LANE_COUNT } from '../../types';
import { sectionMultiplier } from './candidates';
import { comparePriorityDesc, isRiffOrRepeat } from './priority';
import type { CandidateNote, ChartContext, OnsetCluster } from './types';

/** Stray outer 16ths are pruned unless part of a riff or recurring groove. */
function removeStraySixteenths(
  clusters: readonly OnsetCluster[],
  context: ChartContext,
): OnsetCluster[] {
  if (context.explicitBeatCap) return [...clusters];
  return clusters.filter((cl) => (cl.subIndex !== 1 && cl.subIndex !== 3) || isRiffOrRepeat(cl));
}

/** At least 115 ms between non-riff strikes, to prevent machine-gun jitter. */
function enforcePacing(clusters: readonly OnsetCluster[]): OnsetCluster[] {
  const paced: OnsetCluster[] = [];
  for (const cl of clusters) {
    const prev = paced[paced.length - 1];
    if (prev && cl.spotTime - prev.spotTime < 0.115) {
      const isRiffRun = prev.representative.riffScore >= 3 && cl.representative.riffScore >= 3;
      if (!isRiffRun) {
        // Keep only the stronger of the two.
        if (comparePriorityDesc(cl.representative, prev.representative) < 0) {
          paced[paced.length - 1] = cl;
        }
        continue;
      }
    }
    paced.push(cl);
  }
  return paced;
}

/** Buckets in first-seen order. */
function bucketBy(
  clusters: readonly OnsetCluster[],
  keyOf: (cl: OnsetCluster) => number,
): Map<number, OnsetCluster[]> {
  const buckets = new Map<number, OnsetCluster[]>();
  for (const cl of clusters) {
    const bucket = buckets.get(keyOf(cl));
    if (bucket) bucket.push(cl);
    else buckets.set(keyOf(cl), [cl]);
  }
  return buckets;
}

/** The `cap` strongest strikes; the bucket is returned untouched when it fits. */
function strongest(bucket: OnsetCluster[], cap: number): OnsetCluster[] {
  if (bucket.length <= cap) return bucket;
  return [...bucket]
    .sort((a, b) => comparePriorityDesc(a.representative, b.representative))
    .slice(0, cap);
}

/** Per-beat physical + tempo-aware limit on rhythmic strikes (micro). */
function beatCap(bucket: readonly OnsetCluster[], context: ChartContext): number {
  const { config, explicitBeatCap } = context;
  const secMult = sectionMultiplier(context, bucket[0].spotTime);
  let base = config.maxEventsPerBeat;

  if (!explicitBeatCap && bucket[0].beatDuration < 0.44) {
    // Fast tempo (> ~136 BPM): reserve 2-strike beats for riffs, downbeat or
    // bar-midpoint anchors, and energetic choruses.
    const hasRiffOrRepeat = bucket.some(isRiffOrRepeat);
    const hasStrongAnchor = bucket.some((cl) => cl.representative.groupPosStrength >= 3);
    const isHotChorus = secMult >= 0.99 && bucket.some((cl) => cl.representative.beatEnergy >= 0.7);
    if (!hasRiffOrRepeat && !hasStrongAnchor && !isHotChorus) base = 1;
  }
  return Math.max(1, Math.floor(base * secMult));
}

/** Per-bar tempo-aware pacing budget, scaled by song section (meso + macro). */
function barCap(group: number, bucket: readonly OnsetCluster[], context: ChartContext): number {
  const { config, downbeats, explicitGroupCap, fallbackBarSec } = context;
  const secMult = sectionMultiplier(context, bucket[0].spotTime);
  const barSec =
    group >= 0 && group + 1 < downbeats.length
      ? Math.max(0.6, Math.min(4.5, downbeats[group + 1] - downbeats[group]))
      : fallbackBarSec;

  let budget = config.maxEventsPerGroup;
  if (!explicitGroupCap) {
    const byTempo = Math.max(3, Math.round(barSec * config.targetGroupDensityPerSec));
    budget = Math.min(budget, byTempo);

    // A bar that is mostly riff may play it through.
    const hasBarRiff = bucket.filter((cl) => cl.representative.riffScore >= 3).length >= 4;
    if (group >= 0 && hasBarRiff && secMult >= 0.85) {
      budget = Math.min(config.riffEventsPerGroup, Math.max(budget, Math.round(barSec * 4.2)));
    }
  }
  // The pickup before the first downbeat gets half.
  const base = group < 0 ? Math.max(2, Math.floor(budget * 0.5)) : budget;
  return Math.max(1, Math.floor(base * secMult));
}

/** At most `laneCount` simultaneous notes can sit on distinct lanes. */
function trimClusterNotes(cluster: OnsetCluster, laneCount: number): CandidateNote[] {
  if (cluster.notes.length <= laneCount) return cluster.notes;
  // Always keep the outer voices.
  const byPitch = [...cluster.notes].sort((a, b) => a.pitchOrClass - b.pitchOrClass);
  const chosen = new Set<CandidateNote>([byPitch[0], byPitch[byPitch.length - 1]]);
  for (const note of cluster.notes) {
    if (chosen.size >= laneCount) break;
    chosen.add(note);
  }
  return [...chosen];
}

/** Applies every density limit and returns the surviving notes. */
export function thinToDensity(
  clusters: readonly OnsetCluster[],
  context: ChartContext,
): CandidateNote[] {
  const paced = enforcePacing(removeStraySixteenths(clusters, context));

  const afterBeatCap = [...bucketBy(paced, (cl) => cl.beatIndex).values()].flatMap((bucket) =>
    strongest(bucket, beatCap(bucket, context)),
  );

  return [...bucketBy(afterBeatCap, (cl) => cl.groupIndex)].flatMap(([group, bucket]) =>
    strongest(bucket, barCap(group, bucket, context)).flatMap((cl) =>
      trimClusterNotes(cl, LANE_COUNT),
    ),
  );
}
