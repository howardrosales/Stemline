/**
 * The tempo-relative 4-spot snap grid per beat (charting-rules.md §2.1) and
 * where each spot sits inside its bar.
 */
import type { SnapSpot, SubIndex } from './types';

/**
 * Median gap between consecutive beats, ignoring implausible gaps.
 * Not `common.median`: this one averages the middle pair and takes a fallback.
 */
function medianBeatPeriod(beats: readonly number[], fallback: number): number {
  const gaps: number[] = [];
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i] - beats[i - 1];
    if (gap > 0.15 && gap < 2.0) gaps.push(gap);
  }
  if (gaps.length === 0) return fallback;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 0 ? (gaps[mid - 1] + gaps[mid]) / 2 : gaps[mid];
}

/** Valid beats, plus any downbeat they miss, so downbeat lines are always beat starts. */
function mergeDownbeats(
  beats: readonly number[],
  downbeats: readonly number[],
  duration: number,
): number[] {
  const merged = beats.filter((b) => Number.isFinite(b) && b >= 0).sort((a, b) => a - b);
  for (const db of downbeats) {
    if (!Number.isFinite(db) || db < 0 || db > duration) continue;
    if (!merged.some((b) => Math.abs(b - db) <= 0.04)) merged.push(db);
  }
  return merged.sort((a, b) => a - b);
}

/**
 * Extrapolates virtual lead and trailing beats so pickup hits, outro notes and
 * hold offsets stay on grid. With no beats at all, lays them out from the tempo.
 */
function extendBeats(beats: readonly number[], fallbackBeat: number, duration: number): number[] {
  if (beats.length === 0) {
    const even: number[] = [];
    for (let t = 0; t < duration; t += fallbackBeat) even.push(t);
    return even;
  }
  const period = medianBeatPeriod(beats, fallbackBeat);

  let pre = beats[0];
  const prefix: number[] = [];
  while (pre - period > -0.05 && prefix.length < 4) {
    pre -= period;
    if (pre >= -period * 0.5) prefix.unshift(Math.max(0, pre));
    if (pre <= 0) break;
  }
  const extended = [...prefix, ...beats];

  let tail = extended[extended.length - 1];
  while (tail + period <= duration + period * 0.5) {
    tail += period;
    extended.push(tail);
  }
  return extended;
}

/** Drops beats crowding the one before them. */
function dropCrowdedBeats(beats: readonly number[]): number[] {
  const kept: number[] = [];
  for (const b of beats) {
    if (kept.length === 0 || b - kept[kept.length - 1] > 0.08) kept.push(b);
  }
  return kept;
}

function subdivide(
  beats: readonly number[],
  downbeats: readonly number[],
  period: number,
): SnapSpot[] {
  const spots: SnapSpot[] = [];
  for (let beatIndex = 0; beatIndex < beats.length; beatIndex++) {
    const start = beats[beatIndex];
    const next = beatIndex + 1 < beats.length ? beats[beatIndex + 1] : start + period;
    const span = Math.max(0.15, Math.min(2.0, next - start));
    const onDownbeat = downbeats.some((d) => Math.abs(d - start) <= 0.045);
    for (let s = 0; s < 4; s++) {
      spots.push({
        time: start + (span * s) / 4,
        beatIndex,
        subIndex: s as SubIndex,
        beatDuration: span,
        isDownbeat: s === 0 && onDownbeat,
      });
    }
  }
  return spots;
}

export function buildSnapGrid(
  beats: readonly number[],
  downbeats: readonly number[],
  bpm: number,
  duration: number,
): { spots: SnapSpot[]; normalizedBeats: number[] } {
  const safeBpm = Number.isFinite(bpm) && bpm > 20 && bpm < 300 ? bpm : 120;
  const fallbackBeat = 60 / safeBpm;
  const merged = mergeDownbeats(beats, downbeats, duration);
  const normalizedBeats = dropCrowdedBeats(extendBeats(merged, fallbackBeat, duration));
  const period = medianBeatPeriod(normalizedBeats, fallbackBeat);
  return { spots: subdivide(normalizedBeats, downbeats, period), normalizedBeats };
}

function spotMetricRank(spot: SnapSpot): number {
  if (spot.isDownbeat) return 4;
  if (spot.subIndex === 0) return 3; // on-beat
  if (spot.subIndex === 2) return 2; // offbeat midpoint
  return 1; // outer 16th subdivisions
}

/** Binary search for the closest spot; near-ties go to the metrically stronger one. */
export function findNearestSpot(
  spots: readonly SnapSpot[],
  time: number,
  tieMarginSec = 0,
): { spot: SnapSpot; distMs: number } {
  let lo = 0;
  let hi = spots.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spots[mid].time < time) lo = mid + 1;
    else hi = mid;
  }
  let best = spots[lo];
  let bestDist = Math.abs(best.time - time);
  if (lo > 0) {
    const prev = spots[lo - 1];
    const prevDist = Math.abs(prev.time - time);
    const clearlyCloser = prevDist < bestDist - tieMarginSec;
    const strongerTie =
      Math.abs(prevDist - bestDist) <= tieMarginSec && spotMetricRank(prev) > spotMetricRank(best);
    if (clearlyCloser || strongerTie) {
      best = prev;
      bestDist = prevDist;
    }
  }
  return { spot: best, distMs: bestDist * 1000 };
}

/** For each downbeat (bar) index, the index of the beat that opens it. */
export function computeBeatToGroupStartMap(
  beats: readonly number[],
  downbeats: readonly number[],
): Map<number, number> {
  const map = new Map<number, number>();
  for (let group = 0; group < downbeats.length; group++) {
    let bestBeat = 0;
    let bestDist = Infinity;
    for (let i = 0; i < beats.length; i++) {
      const dist = Math.abs(beats[i] - downbeats[group]);
      if (dist < bestDist) {
        bestDist = dist;
        bestBeat = i;
      }
    }
    map.set(group, bestBeat);
  }
  return map;
}

/** Which bar a time falls in, and how strong its place in that bar is (0..4). */
function findGroupInfo(
  downbeats: readonly number[],
  spotTime: number,
): { groupIndex: number; posStrength: number } {
  if (downbeats.length === 0) return { groupIndex: 0, posStrength: 1 };
  // Pickup region: weakest tier (charting-rules.md §2.9)
  if (spotTime < downbeats[0] - 0.005) return { groupIndex: -1, posStrength: 0 };

  let gi = 0;
  for (let i = 0; i < downbeats.length; i++) {
    if (downbeats[i] <= spotTime + 0.005) gi = i;
    else break;
  }
  const start = downbeats[gi];
  let end = start + 2.0;
  if (gi + 1 < downbeats.length) end = downbeats[gi + 1];
  else if (gi > 0) end = start + (start - downbeats[gi - 1]);
  const span = Math.max(0.2, end - start);
  const frac = Math.max(0, Math.min(1, (spotTime - start) / span));

  const near = (at: number, within: number) => Math.abs(frac - at) < within;
  if (near(0, 0.05)) return { groupIndex: gi, posStrength: 4 };
  if (near(0.5, 0.06)) return { groupIndex: gi, posStrength: 3 };
  if (near(0.25, 0.06) || near(0.75, 0.06)) return { groupIndex: gi, posStrength: 2 };
  return { groupIndex: gi, posStrength: 1 };
}

/** Bar position of a snapped spot. `barSlot` is its 16th index counted from the bar start. */
export function barPosition(
  spot: SnapSpot,
  downbeats: readonly number[],
  beatToGroupStart: ReadonlyMap<number, number>,
): { groupIndex: number; posStrength: number; barSlot: number } {
  const { groupIndex, posStrength } = findGroupInfo(downbeats, spot.time);
  let beatInGroup = spot.beatIndex;
  if (groupIndex >= 0) {
    const groupStart = beatToGroupStart.get(groupIndex) ?? spot.beatIndex;
    beatInGroup = Math.max(0, spot.beatIndex - groupStart);
  }
  return { groupIndex, posStrength, barSlot: beatInGroup * 4 + spot.subIndex };
}
