import { enforceMobileGroupLimit } from './engine';
import {
  ChartNote,
  HighwaySong,
  LaneCount,
  SPATIAL_STEM_ORDER,
  SongSection,
  StemId,
} from './types';

export interface RawDrumEvent {
  onset: number;
  class: number;
  velocity?: number;
}

export interface RawPitchedEvent {
  onset: number;
  offset: number;
  pitch: number;
  velocity?: number;
}

export interface AnalysisJson {
  version?: number;
  title?: string;
  duration: number;
  bpm: number;
  beats: number[];
  downbeats: number[];
  sections?: SongSection[];
  /** Per-beat normalized [0..1] stem RMS energy aligned with `beats`. */
  stemEnergy?: Partial<Record<StemId, number[]>>;
  events: {
    drums?: RawDrumEvent[];
    bass?: RawPitchedEvent[];
    guitar?: RawPitchedEvent[];
    piano?: RawPitchedEvent[];
    other?: RawPitchedEvent[];
  };
  stemsReady?: boolean;
  modelsRun?: string[];
}

/**
 * All [pending] charting-rules.md tuning values live in one place so they can be
 * tuned against real songs without touching logic.
 */
export interface ChartConfig {
  laneCount: LaneCount;
  /** Notes farther than this from the nearest 4-spot subdivision are dropped (ms). */
  snapToleranceMs: number;
  /** Same pitch/class within this onset gap collapses to one event (ms). */
  dedupeMs: number;
  /** Minimum note duration to become a hold (ms). Drums never hold. */
  holdMinMs: number;
  /** Maximum hold length cap (seconds). */
  holdMaxSec: number;
  /** Minimum gap between any note (or hold tail) and the next note in the same lane (ms). */
  collisionGapMs: number;
  /** Hard physical cap on rhythmic strikes (onsets) per beat window. */
  maxEventsPerBeat: number;
  /** Soft pacing budget on rhythmic strikes (onsets) per downbeat group (bar). */
  maxEventsPerGroup: number;
  /** Target meso strike rate per bar (strikes/sec) used to scale bar budgets on fast tempos. */
  targetGroupDensityPerSec: number;
  /** Contiguous single-line riff budget per full-energy downbeat bar (e.g. 8th-note bar riff). */
  riffEventsPerGroup: number;
  /** Macro structure multiplier for intro / bridge / outro (chorus never raises above 1.0). */
  reducedSectionMultiplier: number;
  /** Macro structure multiplier for verse sections to contrast against chorus peaks. */
  verseSectionMultiplier: number;
  /** Minimum normalized stem beat RMS energy [0..1] required to chart a note when stemEnergy is present. */
  minStemBeatEnergy: number;
  /** Minimum meaningful event count to show a stem's highway. */
  minStemEvents: number;
  /** Maximum independent simultaneous touch groups (2 for mobile thumbs). */
  maxTouchGroups: number;
}

export const DEFAULT_CHART_CONFIG: ChartConfig = {
  laneCount: 4,
  snapToleranceMs: 55,
  dedupeMs: 35,
  holdMinMs: 240,
  holdMaxSec: 2.2,
  collisionGapMs: 150,
  maxEventsPerBeat: 2,
  maxEventsPerGroup: 6,
  targetGroupDensityPerSec: 3.2,
  riffEventsPerGroup: 8,
  reducedSectionMultiplier: 0.68,
  verseSectionMultiplier: 0.80,
  minStemBeatEnergy: 0.16,
  minStemEvents: 1,
  maxTouchGroups: 2,
};

interface SnapSpot {
  time: number;
  beatIndex: number;
  subIndex: 0 | 1 | 2 | 3; // 0=beat start (on-beat/downbeat), 2=offbeat midpoint, 1/3=outer 16ths
  beatDuration: number;
  isDownbeat: boolean;
}

interface CandidateNote {
  id: string;
  stem: StemId;
  rawOnset: number;
  spotTime: number;
  beatIndex: number;
  beatDuration: number;
  subIndex: 0 | 1 | 2 | 3;
  groupIndex: number; // -1 = pickup region (before first downbeat)
  barSlot: number; // quantized spot index inside downbeat group (beatInBar * 4 + subIndex)
  groupPosStrength: number; // higher = stronger
  beatEnergy: number; // 0..1 normalized stem RMS energy on that beat (1.0 when unavailable)
  repeatRhythmWeight: number; // 0..1 groove-repeat consistency across matching bars
  riffScore: number; // >0 when part of a contiguous melodic/rhythmic riff phrase
  pitchOrClass: number;
  velocity: number; // drums only; 0 for pitched
  isDrum: boolean;
  type: 'tap' | 'hold';
  length: number;
  lane: number;
  rawOrder: number;
}

function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Builds the tempo-relative 4-spot snap grid per beat (charting-rules.md §2.1).
 * Anchors downbeats as beat boundaries when absent and extrapolates virtual
 * lead/trailing beats so pickup hits, outro notes, and hold offsets stay on grid.
 */
function buildSnapGrid(
  beats: number[],
  downbeats: number[],
  bpm: number,
  duration: number
): {
  spots: SnapSpot[];
  normalizedBeats: number[];
} {
  const safeBpm = Number.isFinite(bpm) && bpm > 20 && bpm < 300 ? bpm : 120;
  const fallbackBeat = 60 / safeBpm;
  const cleanBeats = beats
    .filter((b) => Number.isFinite(b) && b >= 0)
    .sort((a, b) => a - b);

  // Merge any BEAT_THIS downbeats missing from beats so downbeat lines are always beat starts.
  for (const db of downbeats) {
    if (!Number.isFinite(db) || db < 0 || db > duration) continue;
    if (!cleanBeats.some((b) => Math.abs(b - db) <= 0.04)) {
      cleanBeats.push(db);
    }
  }
  cleanBeats.sort((a, b) => a - b);

  const normalizedBeats: number[] = [];
  if (cleanBeats.length === 0) {
    for (let t = 0; t < duration; t += fallbackBeat) {
      normalizedBeats.push(t);
    }
  } else {
    const diffs: number[] = [];
    for (let i = 1; i < cleanBeats.length; i++) {
      const d = cleanBeats[i] - cleanBeats[i - 1];
      if (d > 0.15 && d < 2.0) diffs.push(d);
    }
    const medBeat = median(diffs, fallbackBeat);

    let pre = cleanBeats[0];
    const prefix: number[] = [];
    while (pre - medBeat > -0.05 && prefix.length < 4) {
      pre -= medBeat;
      if (pre >= -medBeat * 0.5) {
        prefix.unshift(Math.max(0, pre));
      }
      if (pre <= 0) break;
    }
    normalizedBeats.push(...prefix, ...cleanBeats);

    let tail = normalizedBeats[normalizedBeats.length - 1];
    while (tail + medBeat <= duration + medBeat * 0.5) {
      tail += medBeat;
      normalizedBeats.push(tail);
    }
  }

  const uniqueBeats: number[] = [];
  for (const b of normalizedBeats) {
    if (uniqueBeats.length === 0 || b - uniqueBeats[uniqueBeats.length - 1] > 0.08) {
      uniqueBeats.push(b);
    }
  }

  const diffs: number[] = [];
  for (let i = 1; i < uniqueBeats.length; i++) {
    const d = uniqueBeats[i] - uniqueBeats[i - 1];
    if (d > 0.15 && d < 2.0) diffs.push(d);
  }
  const medBeat = median(diffs, fallbackBeat);

  const spots: SnapSpot[] = [];
  for (let bi = 0; bi < uniqueBeats.length; bi++) {
    const start = uniqueBeats[bi];
    const next = bi + 1 < uniqueBeats.length ? uniqueBeats[bi + 1] : start + medBeat;
    const span = Math.max(0.15, Math.min(2.0, next - start));
    const beatIsDownbeat = downbeats.some((d) => Math.abs(d - start) <= 0.045);
    for (let s = 0; s < 4; s++) {
      spots.push({
        time: start + (span * s) / 4,
        beatIndex: bi,
        subIndex: s as 0 | 1 | 2 | 3,
        beatDuration: span,
        isDownbeat: s === 0 && beatIsDownbeat,
      });
    }
  }

  return { spots, normalizedBeats: uniqueBeats };
}

function spotMetricRank(spot: SnapSpot): number {
  if (spot.isDownbeat) return 4;
  if (spot.subIndex === 0) return 3; // on-beat
  if (spot.subIndex === 2) return 2; // offbeat midpoint
  return 1; // outer 16th subdivisions
}

function findNearestSpot(spots: SnapSpot[], time: number, tieMarginSec = 0): { spot: SnapSpot; distMs: number } {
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
    if (
      prevDist < bestDist - tieMarginSec ||
      (Math.abs(prevDist - bestDist) <= tieMarginSec && spotMetricRank(prev) > spotMetricRank(best))
    ) {
      best = prev;
      bestDist = prevDist;
    }
  }
  return { spot: best, distMs: bestDist * 1000 };
}

/**
 * Snaps a pitched hold's release tail (offset) onto the BEAT_THIS beat/offbeat/downbeat grid,
 * bounded by `[spotTime + holdMinMs, min(spotTime + holdMaxSec, duration - 0.05)]`.
 */
function snapHoldLengthToGrid(
  spots: SnapSpot[],
  onsetSpotTime: number,
  rawOnset: number,
  rawOffset: number,
  duration: number,
  config: ChartConfig
): { type: 'tap' | 'hold'; length: number } {
  const rawDur = Math.max(0, rawOffset - rawOnset);
  const minHoldSec = config.holdMinMs / 1000;
  if (rawDur < minHoldSec) {
    return { type: 'tap', length: 0 };
  }

  const maxAllowedEnd = Math.min(onsetSpotTime + config.holdMaxSec, duration - 0.05);
  const minAllowedEnd = onsetSpotTime + minHoldSec;
  if (maxAllowedEnd < minAllowedEnd) {
    return { type: 'tap', length: 0 };
  }

  const targetEnd = Math.min(onsetSpotTime + rawDur, maxAllowedEnd);
  const { spot: nearest } = findNearestSpot(spots, targetEnd, 0.015);
  let snappedEnd = nearest.time;

  if (snappedEnd > maxAllowedEnd + 1e-4) {
    // Step back to the latest valid grid spot within holdMaxSec & song end.
    let fallback: SnapSpot | null = null;
    for (let i = spots.length - 1; i >= 0; i--) {
      if (spots[i].time <= maxAllowedEnd + 1e-4 && spots[i].time >= minAllowedEnd - 1e-4) {
        fallback = spots[i];
        break;
      }
    }
    snappedEnd = fallback ? fallback.time : maxAllowedEnd;
  } else if (snappedEnd < minAllowedEnd - 1e-4) {
    // Step forward to the earliest valid grid spot if nearest landed just under minHoldSec.
    let forward: SnapSpot | null = null;
    for (let i = 0; i < spots.length; i++) {
      if (spots[i].time >= minAllowedEnd - 1e-4 && spots[i].time <= maxAllowedEnd + 1e-4) {
        forward = spots[i];
        break;
      }
    }
    snappedEnd = forward ? forward.time : targetEnd;
  }

  const finalLen = Math.min(config.holdMaxSec, Math.max(0, snappedEnd - onsetSpotTime));
  if (finalLen + 1e-4 < minHoldSec) {
    return { type: 'tap', length: 0 };
  }
  return {
    type: 'hold',
    length: Number(finalLen.toFixed(4)),
  };
}

function getSectionAtTime(sections: readonly SongSection[], time: number): SongSection | null {
  for (const s of sections) {
    if (time >= s.start && time < s.end) return s;
  }
  return null;
}

/**
 * Macro structure = reducer only (charting-rules.md §3.7 + SongFormer 8-class dynamics):
 * - silence -> 0
 * - intro / bridge / outro -> reducedMultiplier
 * - verse -> verseMultiplier (mildly calmer than chorus)
 * - pre-chorus -> midpoint lift between verse and chorus
 * - chorus / inst -> 1.0 (ceiling never exceeded)
 */
export function getStructureMultiplier(
  sections: readonly SongSection[],
  time: number,
  reducedMultiplier: number,
  verseMultiplier = DEFAULT_CHART_CONFIG.verseSectionMultiplier
): number {
  const sec = getSectionAtTime(sections, time);
  if (!sec) return 1.0;
  if (sec.label === 'silence') return 0;
  if (sec.label === 'intro' || sec.label === 'bridge' || sec.label === 'outro') {
    return reducedMultiplier;
  }
  if (sec.label === 'verse') {
    return Math.min(1.0, Math.max(reducedMultiplier, verseMultiplier));
  }
  if (sec.label === 'pre-chorus') {
    return Math.min(1.0, (Math.min(1.0, verseMultiplier) + 1.0) * 0.5);
  }
  return 1.0;
}

/**
 * Looks up normalized per-beat stem RMS energy [0..1] for `spotTime`.
 * Returns `1.0` cleanly when `stemEnergy` is absent or empty (backwards compatible).
 */
export function getStemEnergyAtTime(
  rawBeats: readonly number[],
  stemEnergyForStem: readonly number[] | undefined,
  spotTime: number
): number {
  if (!stemEnergyForStem || stemEnergyForStem.length === 0 || rawBeats.length === 0) {
    return 1.0;
  }
  const len = Math.min(rawBeats.length, stemEnergyForStem.length);
  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rawBeats[mid] <= spotTime + 0.03) lo = mid;
    else hi = mid - 1;
  }
  const val = stemEnergyForStem[lo];
  return Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 1.0;
}

function findGroupInfo(
  downbeats: readonly number[],
  spotTime: number
): { groupIndex: number; posStrength: number } {
  if (downbeats.length === 0) {
    return { groupIndex: 0, posStrength: 1 };
  }
  if (spotTime < downbeats[0] - 0.005) {
    // Pickup region: weakest tier (charting-rules.md §2.9)
    return { groupIndex: -1, posStrength: 0 };
  }
  let gi = 0;
  for (let i = 0; i < downbeats.length; i++) {
    if (downbeats[i] <= spotTime + 0.005) gi = i;
    else break;
  }
  const start = downbeats[gi];
  const end =
    gi + 1 < downbeats.length
      ? downbeats[gi + 1]
      : gi > 0
        ? start + (start - downbeats[gi - 1])
        : start + 2.0;
  const span = Math.max(0.2, end - start);
  const frac = Math.max(0, Math.min(1, (spotTime - start) / span));

  if (Math.abs(frac - 0) < 0.05) return { groupIndex: gi, posStrength: 4 };
  if (Math.abs(frac - 0.5) < 0.06) return { groupIndex: gi, posStrength: 3 };
  if (Math.abs(frac - 0.25) < 0.06 || Math.abs(frac - 0.75) < 0.06) {
    return { groupIndex: gi, posStrength: 2 };
  }
  return { groupIndex: gi, posStrength: 1 };
}

function computeBeatToGroupStartMap(
  normalizedBeats: readonly number[],
  downbeats: readonly number[]
): Map<number, number> {
  const map = new Map<number, number>();
  if (downbeats.length === 0) return map;
  for (let gi = 0; gi < downbeats.length; gi++) {
    const db = downbeats[gi];
    let bestBi = 0;
    let bestDist = Infinity;
    for (let bi = 0; bi < normalizedBeats.length; bi++) {
      const dist = Math.abs(normalizedBeats[bi] - db);
      if (dist < bestDist) {
        bestDist = dist;
        bestBi = bi;
      }
    }
    map.set(gi, bestBi);
  }
  return map;
}

/**
 * Priority score comparator (charting-rules.md §3.5 & §2.9):
 * Returns < 0 when `a` is stronger than `b` (survives trimming & holds lane priority).
 * Order:
 * 1) Non-pickup > pickup
 * 2) Group position rank (downbeat > midpoint > quarters > interior)
 * 3) Within-beat spot rank (beat start > middle/offbeat line > outer lines)
 * 4) Repeat-rhythm / riff phrase membership (repeated grooves & steady riffs outrank stray noise)
 * 5) Velocity (drums only; pitched stems have no strength data)
 */
function compareStrengthOnly(a: CandidateNote, b: CandidateNote): number {
  const aPickup = a.groupIndex < 0 ? 0 : 1;
  const bPickup = b.groupIndex < 0 ? 0 : 1;
  if (aPickup !== bPickup) return bPickup - aPickup;

  if (a.groupPosStrength !== b.groupPosStrength) {
    return b.groupPosStrength - a.groupPosStrength;
  }

  const sa = spotMetricValue(a.subIndex);
  const sb = spotMetricValue(b.subIndex);
  if (sa !== sb) return sb - sa;

  const repDiff = b.repeatRhythmWeight - a.repeatRhythmWeight;
  if (Math.abs(repDiff) >= 0.15) {
    return repDiff;
  }

  if (a.riffScore !== b.riffScore) {
    return b.riffScore - a.riffScore;
  }

  const energyDiff = b.beatEnergy - a.beatEnergy;
  if (Math.abs(energyDiff) >= 0.2) {
    return energyDiff;
  }

  if (a.velocity !== b.velocity) {
    return b.velocity - a.velocity;
  }

  return 0;
}

function spotMetricValue(subIndex: 0 | 1 | 2 | 3): number {
  if (subIndex === 0) return 3;
  if (subIndex === 2) return 2;
  return 1;
}

/** Higher-strength / deterministic comparator for cap slicing. */
function comparePriorityDesc(a: CandidateNote, b: CandidateNote): number {
  const s = compareStrengthOnly(a, b);
  if (s !== 0) return s;
  if (a.rawOnset !== b.rawOnset) return a.rawOnset - b.rawOnset;
  return a.rawOrder - b.rawOrder;
}

/**
 * Annotated onset strike cluster: groups all simultaneous notes on the same snapped spotTime
 * so 3+ note chords are treated as 1 rhythmic strike under beat/group caps and preserved
 * into enforceMobileGroupLimit.
 */
interface OnsetCluster {
  spotTime: number;
  beatIndex: number;
  beatDuration: number;
  subIndex: 0 | 1 | 2 | 3;
  groupIndex: number;
  barSlot: number;
  notes: CandidateNote[];
  representative: CandidateNote;
}

function clusterByOnset(candidates: CandidateNote[]): OnsetCluster[] {
  const sorted = [...candidates].sort(
    (a, b) => a.spotTime - b.spotTime || comparePriorityDesc(a, b)
  );
  const clusters: OnsetCluster[] = [];
  for (const c of sorted) {
    const prev = clusters[clusters.length - 1];
    if (prev && Math.abs(prev.spotTime - c.spotTime) <= 0.005) {
      prev.notes.push(c);
      if (comparePriorityDesc(c, prev.representative) < 0) {
        prev.representative = c;
      }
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

/**
 * Computes two musical continuity signals directly from the snapped stem candidates:
 * 1) Group-repeat rhythm consistency: compares bar slot signatures across downbeat groups so
 *    repeated grooves keep identical rhythmic skeletons under density trimming.
 * 2) Riff phrases: detects contiguous steady beat/offbeat melodic or rhythmic runs (3+ notes)
 *    so steady riffs are prioritized and not broken mid-phrase.
 */
function annotateRiffsAndGroupRepeats(candidates: CandidateNote[]): void {
  const clusters = clusterByOnset(candidates);
  if (clusters.length === 0) return;

  // 1) Detect contiguous riffs across consecutive onset clusters (steady step gaps <= 1.05 beats).
  let runStart = 0;
  for (let i = 1; i <= clusters.length; i++) {
    const prev = clusters[i - 1];
    const curr = i < clusters.length ? clusters[i] : null;
    const prevSpotFloat = prev.beatIndex + prev.subIndex / 4;
    const currSpotFloat = curr ? curr.beatIndex + curr.subIndex / 4 : Infinity;
    const beatGap = currSpotFloat - prevSpotFloat;
    const continuous = curr !== null && beatGap >= 0.24 && beatGap <= 1.05;

    if (!continuous) {
      const runLen = i - runStart;
      if (runLen >= 3) {
        const score = Math.min(8, runLen);
        for (let k = runStart; k < i; k++) {
          for (const note of clusters[k].notes) {
            note.riffScore = Math.max(note.riffScore, score);
          }
        }
      }
      runStart = i;
    }
  }

  // 2) Group-repeat rhythm matching across non-pickup bars (groupIndex >= 0).
  const slotsByGroup = new Map<number, Set<number>>();
  for (const cl of clusters) {
    if (cl.groupIndex < 0) continue;
    let set = slotsByGroup.get(cl.groupIndex);
    if (!set) {
      set = new Set<number>();
      slotsByGroup.set(cl.groupIndex, set);
    }
    set.add(cl.barSlot);
  }

  const groupIds = Array.from(slotsByGroup.keys()).sort((a, b) => a - b);
  const repeatAffinityByGroupSlot = new Map<string, number>();

  for (const gi of groupIds) {
    const setA = slotsByGroup.get(gi)!;
    if (setA.size === 0) continue;

    const slotWeightedMatches = new Map<number, number>();
    let totalWeight = 0;

    for (const gj of groupIds) {
      if (gi === gj) continue;
      const setB = slotsByGroup.get(gj)!;
      if (setB.size === 0) continue;

      let inter = 0;
      for (const s of setA) {
        if (setB.has(s)) inter++;
      }
      const union = setA.size + setB.size - inter;
      const jaccard = union > 0 ? inter / union : 0;
      if (jaccard >= 0.5 && inter >= 2) {
        // Adjacent/nearby bar repeats carry higher rhythmic lock weight than far chorus echoes
        const proximity = Math.abs(gi - gj) <= 4 ? 1.0 : 0.45;
        const w = jaccard * proximity;
        totalWeight += w;
        for (const s of setA) {
          if (setB.has(s)) {
            slotWeightedMatches.set(s, (slotWeightedMatches.get(s) ?? 0) + w);
          }
        }
      }
    }

    if (totalWeight > 0) {
      for (const s of setA) {
        const weight = (slotWeightedMatches.get(s) ?? 0) / totalWeight;
        repeatAffinityByGroupSlot.set(`${gi}:${s}`, Number(weight.toFixed(3)));
      }
    }
  }

  for (const c of candidates) {
    if (c.groupIndex >= 0) {
      c.repeatRhythmWeight = repeatAffinityByGroupSlot.get(`${c.groupIndex}:${c.barSlot}`) ?? 0;
    }
  }
}

/**
 * Shared global pitch -> lane scale across all pitched stems (charting-rules.md §2.4).
 */
export function computeGlobalPitchBounds(analysis: AnalysisJson): {
  minPitch: number;
  maxPitch: number;
} {
  const pitches: number[] = [];
  for (const stem of ['bass', 'guitar', 'piano', 'other'] as const) {
    for (const ev of analysis.events[stem] ?? []) {
      if (Number.isFinite(ev.pitch)) pitches.push(ev.pitch);
    }
  }
  if (pitches.length < 4) {
    return { minPitch: 36, maxPitch: 76 };
  }
  pitches.sort((a, b) => a - b);
  const p05 = pitches[Math.floor(pitches.length * 0.05)];
  const p95 = pitches[Math.min(pitches.length - 1, Math.floor(pitches.length * 0.95))];
  if (p95 - p05 < 6) {
    const mid = (p05 + p95) / 2;
    return { minPitch: mid - 6, maxPitch: mid + 6 };
  }
  return { minPitch: p05, maxPitch: p95 };
}

export function mapPitchToLane(
  pitch: number,
  minPitch: number,
  maxPitch: number,
  laneCount: LaneCount
): number {
  const span = Math.max(1, maxPitch - minPitch);
  const norm = Math.max(0, Math.min(0.9999, (pitch - minPitch) / span));
  return Math.floor(norm * laneCount);
}

/**
 * Drum class -> lane map (charting-rules.md §2.4).
 */
export function mapDrumClassToLane(drumClass: number, laneCount: LaneCount): number {
  let norm: number;
  if (drumClass === 35 || drumClass === 36) {
    norm = 0.08;
  } else if (drumClass === 41 || drumClass === 43 || drumClass === 45) {
    norm = 0.30;
  } else if (drumClass === 37 || drumClass === 38 || drumClass === 39 || drumClass === 40) {
    norm = 0.36;
  } else if (drumClass === 47 || drumClass === 48 || drumClass === 50) {
    norm = 0.56;
  } else if (drumClass === 42 || drumClass === 44 || drumClass === 46) {
    norm = 0.85;
  } else if (drumClass >= 49 && drumClass <= 59) {
    norm = 0.92;
  } else if (drumClass >= 0 && drumClass <= 12) {
    norm = drumClass / 12;
  } else {
    norm = Math.max(0, Math.min(0.9999, (drumClass - 35) / 28));
  }
  return Math.min(laneCount - 1, Math.max(0, Math.floor(norm * laneCount)));
}

/**
 * Duplicate collapse (charting-rules.md §2.8):
 * same pitch/class + onset within dedupeMs -> drop one, keeping first in list order.
 */
function dedupeRawEvents<T extends { onset: number }>(
  events: readonly T[],
  keyFn: (e: T) => number,
  dedupeMs: number
): T[] {
  const dedupeSec = dedupeMs / 1000;
  const kept: T[] = [];
  const lastOnsetByKey = new Map<number, number[]>();

  for (const ev of events) {
    const key = keyFn(ev);
    const seen = lastOnsetByKey.get(key);
    if (seen && seen.some((t) => Math.abs(t - ev.onset) <= dedupeSec)) {
      continue;
    }
    kept.push(ev);
    if (seen) seen.push(ev.onset);
    else lastOnsetByKey.set(key, [ev.onset]);
  }

  return kept;
}

function noteEndTime(n: CandidateNote): number {
  return n.spotTime + (n.type === 'hold' ? n.length : 0);
}

/**
 * Interval overlap test including safety gap (covers tap+tap, hold+tap, tap+hold, and hold+hold).
 * Two notes on the same lane collide if either note starts before the other finishes + gapSec.
 */
function intervalsConflict(a: CandidateNote, b: CandidateNote, gapSec: number): boolean {
  const aStart = a.spotTime;
  const aEnd = noteEndTime(a);
  const bStart = b.spotTime;
  const bEnd = noteEndTime(b);
  return aStart < bEnd + gapSec - 1e-6 && bStart < aEnd + gapSec - 1e-6;
}

/**
 * Priority-first, interval-aware, order-preserving lane collision resolver (charting-rules.md §3.5 & §3.6):
 * - Strongest candidates claim their exact mapped lanes first (normal flow = exact bands).
 * - Equal-strength simultaneous notes spread left-to-right preserving ascending pitch order.
 * - Whenever a weaker note overlaps an existing note or hold tail within `collisionGapMs` on the
 *   same lane (tap+tap, hold+tap, tap+hold, or overlapping hold+hold), nudge order-preserving
 *   (lower pitch left, higher pitch right) into the nearest completely free adjacent lane;
 *   if no free order-preserving lane exists, drop the weaker candidate.
 */
function resolveLaneCollisions(
  candidates: CandidateNote[],
  laneCount: LaneCount,
  collisionGapMs: number
): CandidateNote[] {
  const gapSec = collisionGapMs / 1000;
  const placedByLane: CandidateNote[][] = Array.from({ length: laneCount }, () => []);
  const allPlaced: CandidateNote[] = [];

  const getConflictingInLane = (lane: number, c: CandidateNote): CandidateNote[] =>
    placedByLane[lane].filter((occ) => intervalsConflict(c, occ, gapSec));

  const isLaneOrderValid = (lane: number, c: CandidateNote): boolean => {
    for (const occ of allPlaced) {
      if (!intervalsConflict(c, occ, gapSec)) continue;
      if (c.pitchOrClass < occ.pitchOrClass && lane >= occ.lane) return false;
      if (c.pitchOrClass > occ.pitchOrClass && lane <= occ.lane) return false;
    }
    return true;
  };

  // Group into priority-descending order; equal-strength ties at the same spot sort ascending pitch.
  const ordered = [...candidates].sort((a, b) => {
    const s = compareStrengthOnly(a, b);
    if (s !== 0) return s;
    const sameSpot = Math.abs(a.spotTime - b.spotTime) <= 0.005;
    if (sameSpot && a.pitchOrClass !== b.pitchOrClass) {
      return a.pitchOrClass - b.pitchOrClass;
    }
    if (a.rawOnset !== b.rawOnset) return a.rawOnset - b.rawOnset;
    return a.rawOrder - b.rawOrder;
  });

  // Pre-handle simultaneous same-spot clusters sitting at extreme right edge (e.g. two notes in lane 3)
  // by trying to place higher-pitch right and lower-pitch left cleanly when adjacent free lanes exist.
  for (let i = 0; i < ordered.length; i++) {
    const c = ordered[i];
    const sameSpotEqualStrength =
      i + 1 < ordered.length &&
      compareStrengthOnly(c, ordered[i + 1]) === 0 &&
      Math.abs(c.spotTime - ordered[i + 1].spotTime) <= 0.005;

    if (sameSpotEqualStrength && c.lane === laneCount - 1 && ordered[i + 1].lane === laneCount - 1) {
      // Swap placement order inside this cluster edge so higher pitch anchors rightmost and lower nudges left
      const j = i;
      let k = i;
      while (
        k + 1 < ordered.length &&
        compareStrengthOnly(ordered[j], ordered[k + 1]) === 0 &&
        Math.abs(ordered[j].spotTime - ordered[k + 1].spotTime) <= 0.005
      ) {
        k++;
      }
      const sub = ordered.slice(j, k + 1).reverse();
      ordered.splice(j, k - j + 1, ...sub);
      i = k;
    }
  }

  for (const c of ordered) {
    const directConflicts = getConflictingInLane(c.lane, c);
    if (directConflicts.length === 0 && isLaneOrderValid(c.lane, c)) {
      placedByLane[c.lane].push(c);
      allPlaced.push(c);
      continue;
    }

    // Same lane + same beat line collision: drop the weaker colliding note rather than
    // shifting it onto a neighbor lane belonging to a different pitch/drum band.
    const sameSpotSameLaneConflict = directConflicts.some(
      (occ) => Math.abs(occ.spotTime - c.spotTime) <= 0.005
    );
    if (sameSpotSameLaneConflict) {
      continue;
    }

    // Determine preferred direction from pitch comparison vs conflicting notes
    const lowerThanConflict = directConflicts.some((o) => c.pitchOrClass < o.pitchOrClass);
    const higherThanConflict = directConflicts.some((o) => c.pitchOrClass > o.pitchOrClass);

    const offsets: number[] = [];
    for (let d = 1; d < laneCount; d++) {
      if (lowerThanConflict && !higherThanConflict) {
        offsets.push(-d, d);
      } else if (higherThanConflict && !lowerThanConflict) {
        offsets.push(d, -d);
      } else {
        offsets.push(d, -d);
      }
    }

    let chosen = -1;
    for (const delta of offsets) {
      const target = c.lane + delta;
      if (target < 0 || target >= laneCount) continue;
      if (getConflictingInLane(target, c).length === 0 && isLaneOrderValid(target, c)) {
        chosen = target;
        break;
      }
    }

    // If strict global order across all overlapping notes blocked every free lane while the note
    // collided only on its own lane's pitch order, fall back to direct-conflict order preservation
    if (chosen === -1) {
      for (const delta of offsets) {
        const target = c.lane + delta;
        if (target < 0 || target >= laneCount) continue;
        if (getConflictingInLane(target, c).length > 0) continue;
        const respectsDirect = directConflicts.every((occ) => {
          if (c.pitchOrClass < occ.pitchOrClass) return target < occ.lane;
          if (c.pitchOrClass > occ.pitchOrClass) return target > occ.lane;
          return true;
        });
        if (respectsDirect) {
          chosen = target;
          break;
        }
      }
    }

    if (chosen !== -1) {
      const nudged = { ...c, lane: chosen };
      placedByLane[chosen].push(nudged);
      allPlaced.push(nudged);
    }
    // Otherwise no free order-preserving lane -> drop the weaker candidate!
  }

  return allPlaced;
}

function chartSingleStem(
  stem: StemId,
  rawEvents: readonly (RawDrumEvent | RawPitchedEvent)[],
  spots: SnapSpot[],
  rawBeats: readonly number[],
  stemEnergyForStem: readonly number[] | undefined,
  downbeats: readonly number[],
  beatToGroupStart: ReadonlyMap<number, number>,
  sections: readonly SongSection[],
  pitchBounds: { minPitch: number; maxPitch: number },
  duration: number,
  config: ChartConfig,
  explicitBeatCap: boolean,
  explicitGroupCap: boolean,
  fallbackBarSec: number
): ChartNote[] {
  if (rawEvents.length === 0) return [];
  const isDrum = stem === 'drums';

  // Dedupe exact same pitch/class within dedupeMs (keeps first in list order)
  const deduped = dedupeRawEvents(
    rawEvents,
    (ev) => (isDrum ? (ev as RawDrumEvent).class : (ev as RawPitchedEvent).pitch),
    config.dedupeMs
  );

  const candidates: CandidateNote[] = [];
  let seq = 0;

  for (let i = 0; i < deduped.length; i++) {
    const ev = deduped[i];
    if (!Number.isFinite(ev.onset) || ev.onset < 0 || ev.onset >= duration) continue;

    const { spot, distMs } = findNearestSpot(spots, ev.onset, 0.004);
    if (distMs > config.snapToleranceMs) continue;
    if (spot.time >= duration) continue;

    const secMult = getStructureMultiplier(
      sections,
      spot.time,
      config.reducedSectionMultiplier,
      config.verseSectionMultiplier
    );
    if (secMult <= 0) continue;

    // Meso bleed gate: drop stray quiet transcription notes where RoFormer stem audio is practically silent
    const beatEnergy = getStemEnergyAtTime(rawBeats, stemEnergyForStem, spot.time);
    if (beatEnergy < config.minStemBeatEnergy) continue;

    const { groupIndex, posStrength } = findGroupInfo(downbeats, spot.time);
    const groupStartBeat = groupIndex >= 0 ? (beatToGroupStart.get(groupIndex) ?? spot.beatIndex) : 0;
    const beatInGroup = groupIndex >= 0 ? Math.max(0, spot.beatIndex - groupStartBeat) : spot.beatIndex;
    const barSlot = beatInGroup * 4 + spot.subIndex;

    const pitchOrClass = isDrum ? (ev as RawDrumEvent).class : (ev as RawPitchedEvent).pitch;
    const lane = isDrum
      ? mapDrumClassToLane(pitchOrClass, config.laneCount)
      : mapPitchToLane(pitchOrClass, pitchBounds.minPitch, pitchBounds.maxPitch, config.laneCount);

    let type: 'tap' | 'hold' = 'tap';
    let length = 0;
    if (!isDrum) {
      const pEv = ev as RawPitchedEvent;
      const snappedHold = snapHoldLengthToGrid(
        spots,
        spot.time,
        pEv.onset,
        pEv.offset ?? pEv.onset,
        duration,
        config
      );
      type = snappedHold.type;
      length = snappedHold.length;
    }

    candidates.push({
      id: `${stem}_${++seq}`,
      stem,
      rawOnset: ev.onset,
      spotTime: Number(spot.time.toFixed(4)),
      beatIndex: spot.beatIndex,
      beatDuration: spot.beatDuration,
      subIndex: spot.subIndex,
      groupIndex,
      barSlot,
      groupPosStrength: posStrength,
      beatEnergy,
      repeatRhythmWeight: 0,
      riffScore: 0,
      pitchOrClass,
      velocity: Math.round(ev.velocity ?? (isDrum ? 80 : 0)),
      isDrum,
      type,
      length,
      lane,
      rawOrder: i,
    });
  }

  // Score riffs & repeated bar-rhythm grooves BEFORE density trimming so repeats/riffs survive intact.
  annotateRiffsAndGroupRepeats(candidates);

  // Cluster simultaneous notes by beat line (spotTime) so 3+ note chords count as 1 strike and stay intact.
  const allClusters = clusterByOnset(candidates);

  // Micro outer-16th cleanup on fast tempos (> ~130 BPM, beatDuration < 0.46s):
  // stray outer 16ths (subIndex 1 or 3, <115ms apart) are pruned unless part of an intentional riff or recurring groove.
  const microFilteredClusters = allClusters.filter((cl) => {
    if (explicitBeatCap) return true;
    if (cl.subIndex !== 1 && cl.subIndex !== 3) return true;
    if (cl.beatDuration >= 0.46) return true;
    return cl.representative.riffScore >= 3 || cl.representative.repeatRhythmWeight >= 0.5;
  });

  // Per-cluster cap: at most `laneCount` (4) simultaneous notes can sit on distinct lanes without colliding.
  const trimClusterNotes = (cl: OnsetCluster): CandidateNote[] => {
    if (cl.notes.length <= config.laneCount) return cl.notes;
    const byPitch = [...cl.notes].sort((a, b) => a.pitchOrClass - b.pitchOrClass);
    const chosen = new Set<CandidateNote>([byPitch[0], byPitch[byPitch.length - 1]]);
    for (const n of cl.notes) {
      if (chosen.size >= config.laneCount) break;
      chosen.add(n);
    }
    return Array.from(chosen);
  };

  // Trim order Step 1 (MICRO): per-beat physical + tempo-aware limit on rhythmic strikes
  const clustersByBeat = new Map<number, OnsetCluster[]>();
  for (const cl of microFilteredClusters) {
    const arr = clustersByBeat.get(cl.beatIndex);
    if (arr) arr.push(cl);
    else clustersByBeat.set(cl.beatIndex, [cl]);
  }
  const afterBeatClusters: OnsetCluster[] = [];
  for (const bucket of clustersByBeat.values()) {
    const secMult = getStructureMultiplier(
      sections,
      bucket[0].spotTime,
      config.reducedSectionMultiplier,
      config.verseSectionMultiplier
    );
    const beatDur = bucket[0].beatDuration;
    let baseBeatCap = config.maxEventsPerBeat;
    if (!explicitBeatCap && beatDur < 0.44) {
      // Fast tempo (> ~136 BPM): reserve 2-strike beats for riffs, downbeat/bar-midpoint anchors, or energetic choruses
      const hasRiffOrRepeat = bucket.some(
        (cl) => cl.representative.riffScore >= 3 || cl.representative.repeatRhythmWeight >= 0.5
      );
      const hasStrongAnchor = bucket.some((cl) => cl.representative.groupPosStrength >= 3);
      const isHotChorus = secMult >= 0.99 && bucket.some((cl) => cl.representative.beatEnergy >= 0.7);
      if (!hasRiffOrRepeat && !hasStrongAnchor && !isHotChorus) {
        baseBeatCap = 1;
      }
    }
    const cap = Math.max(1, Math.floor(baseBeatCap * secMult));
    if (bucket.length <= cap) {
      afterBeatClusters.push(...bucket);
    } else {
      afterBeatClusters.push(
        ...[...bucket]
          .sort((a, b) => comparePriorityDesc(a.representative, b.representative))
          .slice(0, cap)
      );
    }
  }

  // Trim order Step 2 (MESO + MACRO): per-downbeat-bar tempo-aware pacing budget + section scaling
  const clustersByGroup = new Map<number, OnsetCluster[]>();
  for (const cl of afterBeatClusters) {
    const arr = clustersByGroup.get(cl.groupIndex);
    if (arr) arr.push(cl);
    else clustersByGroup.set(cl.groupIndex, [cl]);
  }
  const afterGroupNotes: CandidateNote[] = [];
  for (const [gi, bucket] of clustersByGroup.entries()) {
    const secMult = getStructureMultiplier(
      sections,
      bucket[0].spotTime,
      config.reducedSectionMultiplier,
      config.verseSectionMultiplier
    );
    const barDurationSec =
      gi >= 0 && gi + 1 < downbeats.length
        ? Math.max(0.6, Math.min(4.5, downbeats[gi + 1] - downbeats[gi]))
        : fallbackBarSec;
    const tempoBarCeiling = explicitGroupCap
      ? config.maxEventsPerGroup
      : Math.min(
          config.maxEventsPerGroup,
          Math.max(3, Math.round(barDurationSec * config.targetGroupDensityPerSec))
        );

    const hasBarRiff = bucket.filter((cl) => cl.representative.riffScore >= 3).length >= 4;
    const effectiveMaxGroup =
      gi >= 0 && !explicitGroupCap && hasBarRiff && secMult >= 0.85
        ? Math.min(
            config.riffEventsPerGroup,
            Math.max(tempoBarCeiling, Math.round(barDurationSec * 4.2))
          )
        : tempoBarCeiling;
    const baseCap = gi < 0 ? Math.max(2, Math.floor(effectiveMaxGroup * 0.5)) : effectiveMaxGroup;
    const cap = Math.max(1, Math.floor(baseCap * secMult));

    const keptClusters =
      bucket.length <= cap
        ? bucket
        : [...bucket]
            .sort((a, b) => comparePriorityDesc(a.representative, b.representative))
            .slice(0, cap);

    for (const cl of keptClusters) {
      afterGroupNotes.push(...trimClusterNotes(cl));
    }
  }

  // Resolve lane collisions (tap+tap, hold+tap, tap+hold, hold+hold) preserving priority & pitch order
  const resolved = resolveLaneCollisions(afterGroupNotes, config.laneCount, config.collisionGapMs);

  resolved.sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane || a.rawOrder - b.rawOrder);
  const chartNotes: ChartNote[] = resolved.map((c) => ({
    id: c.id,
    stem: c.stem,
    spotTime: c.spotTime,
    lane: c.lane,
    type: c.type,
    length: c.type === 'hold' ? c.length : 0,
  }));

  if (chartNotes.length < config.minStemEvents) return [];

  // Enforce mobile two-thumb group rule (1–2 ungrouped; 3+ on the same beat line merge closest adjacent pair into a chord bar)
  return enforceMobileGroupLimit(chartNotes, config.maxTouchGroups);
}

/**
 * Full charting pipeline: converts raw Stemline analysis.json into a playable HighwaySong.
 */
export function buildChartFromAnalysis(
  analysis: AnalysisJson,
  options: {
    id?: string;
    title?: string;
    config?: Partial<ChartConfig>;
  } = {}
): HighwaySong {
  const explicitBeatCap = options.config?.maxEventsPerBeat !== undefined;
  const explicitGroupCap = options.config?.maxEventsPerGroup !== undefined;
  const config: ChartConfig = { ...DEFAULT_CHART_CONFIG, ...(options.config ?? {}) };
  const duration = Math.max(0.5, Number(analysis.duration) || 0);
  const bpm = Number.isFinite(analysis.bpm) && analysis.bpm > 0 ? Math.round(analysis.bpm * 100) / 100 : 120;
  const rawBeats = (Array.isArray(analysis.beats) ? analysis.beats : []).filter(
    (b) => Number.isFinite(b) && b >= 0
  );
  const sections: SongSection[] = Array.isArray(analysis.sections) ? analysis.sections : [];
  const downbeats = (Array.isArray(analysis.downbeats) ? analysis.downbeats : [])
    .filter((d) => Number.isFinite(d) && d >= 0)
    .sort((a, b) => a - b);

  const { spots, normalizedBeats } = buildSnapGrid(rawBeats, downbeats, bpm, duration);
  const beatToGroupStart = computeBeatToGroupStartMap(normalizedBeats, downbeats);
  const pitchBounds = computeGlobalPitchBounds(analysis);
  const fallbackBarSec = Math.max(0.8, Math.min(4.0, (60 / bpm) * 4));
  const stemEnergy = analysis.stemEnergy ?? {};

  const stems: Record<StemId, ChartNote[]> = {
    drums: chartSingleStem('drums', analysis.events?.drums ?? [], spots, rawBeats, stemEnergy.drums, downbeats, beatToGroupStart, sections, pitchBounds, duration, config, explicitBeatCap, explicitGroupCap, fallbackBarSec),
    bass: chartSingleStem('bass', analysis.events?.bass ?? [], spots, rawBeats, stemEnergy.bass, downbeats, beatToGroupStart, sections, pitchBounds, duration, config, explicitBeatCap, explicitGroupCap, fallbackBarSec),
    guitar: chartSingleStem('guitar', analysis.events?.guitar ?? [], spots, rawBeats, stemEnergy.guitar, downbeats, beatToGroupStart, sections, pitchBounds, duration, config, explicitBeatCap, explicitGroupCap, fallbackBarSec),
    piano: chartSingleStem('piano', analysis.events?.piano ?? [], spots, rawBeats, stemEnergy.piano, downbeats, beatToGroupStart, sections, pitchBounds, duration, config, explicitBeatCap, explicitGroupCap, fallbackBarSec),
    other: chartSingleStem('other', analysis.events?.other ?? [], spots, rawBeats, stemEnergy.other, downbeats, beatToGroupStart, sections, pitchBounds, duration, config, explicitBeatCap, explicitGroupCap, fallbackBarSec),
  };

  for (const stem of SPATIAL_STEM_ORDER) {
    if (stems[stem].length < config.minStemEvents) {
      stems[stem] = [];
    }
  }

  return {
    id: options.id ?? `imported-${Date.now()}`,
    title: options.title ?? 'Imported Track',
    bpm,
    duration,
    nativeLaneCount: config.laneCount,
    beats: normalizedBeats,
    downbeats,
    sections,
    stems,
  };
}
