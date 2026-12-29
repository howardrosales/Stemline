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
  /** 'gm' once drum classes are General MIDI (see drumClasses.ts). */
  drumMap?: 'gm';
  /** A finished chart carried by songs from the shared library (checked before use). */
  chart?: unknown;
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
 * same pitch/class + onset within dedupeMs -> keep the stronger event
 * (higher velocity, then longer duration for pitched stems) instead of blindly keeping the first.
 */
function dedupeRawEvents<T extends { onset: number; velocity?: number; offset?: number }>(
  events: readonly T[],
  keyFn: (e: T) => number,
  dedupeMs: number
): T[] {
  const dedupeSec = dedupeMs / 1000;
  const kept: T[] = [];
  const keptIndicesByKey = new Map<number, number[]>();

  const isStronger = (candidate: T, existing: T): boolean => {
    const cv = candidate.velocity ?? 0;
    const ev = existing.velocity ?? 0;
    if (cv !== ev) return cv > ev;
    const cd = candidate.offset !== undefined ? candidate.offset - candidate.onset : 0;
    const ed = existing.offset !== undefined ? existing.offset - existing.onset : 0;
    return cd > ed + 1e-4;
  };

  for (const ev of events) {
    const key = keyFn(ev);
    const seen = keptIndicesByKey.get(key);
    if (seen) {
      let dupIdx = -1;
      for (const ki of seen) {
        if (Math.abs(kept[ki].onset - ev.onset) <= dedupeSec) {
          dupIdx = ki;
          break;
        }
      }
      if (dupIdx !== -1) {
        if (isStronger(ev, kept[dupIdx])) {
          kept[dupIdx] = ev;
        }
        continue;
      }
      seen.push(kept.length);
    } else {
      keptIndicesByKey.set(key, [kept.length]);
    }
    kept.push(ev);
  }

  return kept;
}

/**
 * Prunes acoustic harmonic overtones and enforces monophonic purity (charting-rules.md §2.8):
 * - Bass: strictly monophonic. In rhythm games, bass highways are single-note driving lines.
 *   Any secondary notes at the same onset are transcription overtones or fret artifacts.
 *   Keep only the single strongest note (highest velocity; on tie, lower fundamental pitch).
 * - Pitched stems (guitar, piano, other): detect octave overtones (+12, +24 st), compound fifths (+19 st),
 *   fifths (+7 st with lower energy), and unison duplicates (<= 1.8 st) occurring at the same onset (<= 45ms).
 *   The weaker secondary note is an overtone of the fundamental acoustic note and is pruned.
 */
function pruneHarmonicsAndOvertones(
  events: readonly RawPitchedEvent[],
  stem: StemId
): RawPitchedEvent[] {
  if (events.length <= 1) return [...events];

  const sorted = [...events].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  const onsetClusters: RawPitchedEvent[][] = [];

  for (const ev of sorted) {
    const prevCluster = onsetClusters[onsetClusters.length - 1];
    if (prevCluster && Math.abs(prevCluster[0].onset - ev.onset) <= 0.045) {
      prevCluster.push(ev);
    } else {
      onsetClusters.push([ev]);
    }
  }

  const pruned: RawPitchedEvent[] = [];

  for (const cluster of onsetClusters) {
    if (cluster.length === 1) {
      pruned.push(cluster[0]);
      continue;
    }

    // 1) Bass: strictly monophonic (1 note per onset)
    if (stem === 'bass') {
      let best = cluster[0];
      for (let i = 1; i < cluster.length; i++) {
        const cur = cluster[i];
        const curV = cur.velocity ?? 80;
        const bestV = best.velocity ?? 80;
        if (curV > bestV) {
          best = cur;
        } else if (curV === bestV && cur.pitch < best.pitch) {
          best = cur;
        }
      }
      pruned.push(best);
      continue;
    }

    // 2) Pitched stems: check pairs for harmonic overtone relations
    const dropped = new Set<RawPitchedEvent>();
    const byStrength = [...cluster].sort((a, b) => (b.velocity ?? 80) - (a.velocity ?? 80));

    for (let i = 0; i < byStrength.length; i++) {
      const primary = byStrength[i];
      if (dropped.has(primary)) continue;
      const pV = primary.velocity ?? 80;

      for (let j = i + 1; j < byStrength.length; j++) {
        const candidate = byStrength[j];
        if (dropped.has(candidate)) continue;
        const cV = candidate.velocity ?? 80;

        const diff = Math.abs(primary.pitch - candidate.pitch);
        const isOctave = Math.abs(diff - 12) <= 1.2 || Math.abs(diff - 24) <= 1.2;
        const isCompoundFifth = Math.abs(diff - 19) <= 1.2;
        const isUnisonDrift = diff <= 1.8;
        const isFifth = Math.abs(diff - 7) <= 0.8;

        // Unison/vibrato drift (<= 1.8 st) is always a duplicate detection artifact
        if (isUnisonDrift) {
          dropped.add(candidate);
          continue;
        }

        // Acoustic overtones (octaves, 3rd harmonics, 5ths) have lower velocity than the fundamental.
        // If candidate velocity is at least 12 units lower, it is an acoustic overtone artifact of the fundamental note.
        const isWeaker = pV - cV >= 12;
        if (isWeaker && (isOctave || isCompoundFifth || isFifth)) {
          dropped.add(candidate);
        }
      }
    }

    for (const ev of cluster) {
      if (!dropped.has(ev)) {
        pruned.push(ev);
      }
    }
  }

  return pruned;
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
 * Snaps a trimmed hold release tail backward to the latest valid grid spot within
 * `[startTime + minHoldSec, maxAllowedEnd]`. Returns null if trimming cannot keep a valid hold.
 */
function snapHoldTailBackward(
  spots: readonly SnapSpot[],
  startTime: number,
  maxAllowedEnd: number,
  minHoldSec: number
): number | null {
  const minEnd = startTime + minHoldSec;
  if (maxAllowedEnd + 1e-4 < minEnd) return null;
  for (let i = spots.length - 1; i >= 0; i--) {
    const t = spots[i].time;
    if (t <= maxAllowedEnd + 1e-4 && t >= minEnd - 1e-4) {
      return Number((t - startTime).toFixed(4));
    }
  }
  return Number((maxAllowedEnd - startTime).toFixed(4));
}

/**
 * Priority-first, interval-aware, order-preserving lane collision resolver (charting-rules.md §3.5 & §3.6):
 * - Strongest candidates claim their exact mapped lanes first (normal flow = exact bands).
 * - Equal-strength simultaneous notes spread left-to-right preserving ascending pitch order.
 * - Whenever a weaker note overlaps an existing note or hold tail within `collisionGapMs` on the
 *   same lane (tap+tap, hold+tap, tap+hold, or overlapping hold+hold):
 *   1) For exact same-lane + same-beat collisions, drop the weaker note immediately to preserve band mapping.
 *   2) Otherwise try nudging order-preserving into the nearest free adjacent lane.
 *   3) If no free lane exists and the colliding note is a hold whose *tail* only hits later notes on its own lane,
 *      trim the hold tail back onto the grid (or convert it to a tap if shorter than `holdMinMs`).
 *   4) Drop only as the final resort.
 */
function resolveLaneCollisions(
  candidates: CandidateNote[],
  laneCount: LaneCount,
  collisionGapMs: number,
  spots: readonly SnapSpot[] = [],
  holdMinMs = DEFAULT_CHART_CONFIG.holdMinMs
): CandidateNote[] {
  const gapSec = collisionGapMs / 1000;
  const minHoldSec = holdMinMs / 1000;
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
      continue;
    }

    // Fallback before dropping: if this is a hold whose onset itself is clear on its mapped lane
    // and only its tail runs into a later note, trim the tail back onto the grid.
    if (c.type === 'hold' && c.length > 0 && directConflicts.length > 0) {
      let earliestLaterStart = Infinity;
      let onsetClear = true;
      for (const occ of directConflicts) {
        if (occ.spotTime < c.spotTime + gapSec - 1e-6) {
          onsetClear = false;
          break;
        }
        if (occ.spotTime < earliestLaterStart) {
          earliestLaterStart = occ.spotTime;
        }
      }
      if (onsetClear && Number.isFinite(earliestLaterStart)) {
        const maxEnd = earliestLaterStart - gapSec;
        const trimmedLen = snapHoldTailBackward(spots, c.spotTime, maxEnd, minHoldSec);
        if (trimmedLen !== null && trimmedLen >= minHoldSec - 1e-4) {
          const adjusted: CandidateNote = { ...c, type: 'hold', length: trimmedLen };
          if (
            getConflictingInLane(adjusted.lane, adjusted).length === 0 &&
            isLaneOrderValid(adjusted.lane, adjusted)
          ) {
            placedByLane[adjusted.lane].push(adjusted);
            allPlaced.push(adjusted);
            continue;
          }
        }
      }
    }
    // Otherwise no free order-preserving lane and onset cannot be salvaged -> drop the weaker candidate!
  }

  return allPlaced;
}

interface TouchGroup {
  startTime: number;
  endTime: number;
  notes: ChartNote[];
  representative: CandidateNote;
  isHold: boolean;
}

/**
 * Enforces the mobile two-thumb budget across *all instants in time* (not just identical onsets):
 * covers staggered holds across different lanes, taps arriving while 2 holds are active,
 * and chords arriving during 1+ active holds.
 *
 * Layered resolution (drop is strictly the final resort):
 * 1) Trim an active hold group's tail backward onto the beat/offbeat grid (preferring a hold
 *    that stays >= holdMinMs, weakest strength first, then oldest start time first).
 * 2) If no active hold can stay >= holdMinMs after trimming, convert the weakest active hold
 *    group into a tap so both musical attacks remain playable.
 * 3) Drop an incoming weaker group only if freeing thumbs is impossible.
 */
function enforceActiveTouchBudget(
  notes: ChartNote[],
  candidateById: ReadonlyMap<string, CandidateNote>,
  spots: readonly SnapSpot[],
  maxTouchGroups: number,
  collisionGapMs: number,
  holdMinMs: number
): ChartNote[] {
  if (notes.length === 0 || maxTouchGroups < 1) return notes;
  const gapSec = collisionGapMs / 1000;
  const minHoldSec = holdMinMs / 1000;
  const byId = new Map<string, ChartNote>();
  const working = notes.map((n) => {
    const copy = { ...n };
    byId.set(copy.id, copy);
    return copy;
  });

  // Partition into chronological onset clusters (within 5ms).
  working.sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);
  const onsetClusters: ChartNote[][] = [];
  for (const n of working) {
    const prev = onsetClusters[onsetClusters.length - 1];
    if (prev && Math.abs(prev[0].spotTime - n.spotTime) <= 0.005) {
      prev.push(n);
    } else {
      onsetClusters.push([n]);
    }
  }

  const droppedIds = new Set<string>();
  const activeHoldGroups: TouchGroup[] = [];

  const groupEndTime = (members: readonly ChartNote[]): number => {
    let maxEnd = members[0].spotTime;
    for (const m of members) {
      const end = m.spotTime + (m.type === 'hold' ? m.length : 0);
      if (end > maxEnd) maxEnd = end;
    }
    return maxEnd;
  };

  const pickBestVictimIndex = (onsetTime: number): { idx: number; canStayHold: boolean } => {
    const trimmable: number[] = [];
    for (let i = 0; i < activeHoldGroups.length; i++) {
      const g = activeHoldGroups[i];
      const maxEnd = onsetTime - gapSec;
      const trimmedLen = snapHoldTailBackward(spots, g.startTime, maxEnd, minHoldSec);
      if (trimmedLen !== null && trimmedLen >= minHoldSec - 1e-4) {
        trimmable.push(i);
      }
    }

    const pool = trimmable.length > 0 ? trimmable : activeHoldGroups.map((_, i) => i);
    // Pick weakest musical strength first; on ties, release the oldest/earliest-started hold first.
    let bestIdx = pool[0];
    for (let k = 1; k < pool.length; k++) {
      const i = pool[k];
      const cur = activeHoldGroups[i];
      const best = activeHoldGroups[bestIdx];
      const strengthCmp = compareStrengthOnly(best.representative, cur.representative);
      if (strengthCmp < 0) {
        // cur is weaker than best -> prefer cur as victim
        bestIdx = i;
      } else if (strengthCmp === 0 && cur.startTime < best.startTime) {
        bestIdx = i;
      }
    }
    return { idx: bestIdx, canStayHold: trimmable.length > 0 };
  };

  const releaseHoldGroup = (idx: number, onsetTime: number, canStayHold: boolean): void => {
    const victim = activeHoldGroups[idx];
    const maxEnd = onsetTime - gapSec;
    if (canStayHold) {
      for (const m of victim.notes) {
        if (m.type !== 'hold' || m.length <= 0) continue;
        const mEnd = m.spotTime + m.length;
        if (mEnd > maxEnd + 1e-6) {
          const trimmedLen = snapHoldTailBackward(spots, m.spotTime, maxEnd, minHoldSec);
          if (trimmedLen !== null && trimmedLen >= minHoldSec - 1e-4) {
            m.length = trimmedLen;
          } else {
            // Cannot stay hold -> drop this note rather than turning it into an unexpected tap
            droppedIds.add(m.id);
          }
        }
      }
    } else {
      // Cannot stay hold -> drop all notes in the victim hold group
      for (const m of victim.notes) {
        droppedIds.add(m.id);
      }
    }
    victim.endTime = groupEndTime(victim.notes);
    victim.isHold = victim.notes.some((m) => m.type === 'hold' && m.length > 0 && !droppedIds.has(m.id));
    activeHoldGroups.splice(idx, 1);
  };

  for (const cluster of onsetClusters) {
    const onsetTime = cluster[0].spotTime;

    // Retire holds whose thumb is already freed with >= gapSec breathing room.
    for (let i = activeHoldGroups.length - 1; i >= 0; i--) {
      if (activeHoldGroups[i].endTime <= onsetTime - gapSec + 1e-6) {
        activeHoldGroups.splice(i, 1);
      }
    }

    // Build independent touch groups for this onset (chord bar members share 1 thumb).
    const groupMap = new Map<string, ChartNote[]>();
    for (const n of cluster) {
      const key = n.chordId ?? `__single_${n.id}`;
      const arr = groupMap.get(key);
      if (arr) arr.push(n);
      else groupMap.set(key, [n]);
    }
    const incomingGroups: TouchGroup[] = [];
    for (const members of groupMap.values()) {
      let rep = candidateById.get(members[0].id)!;
      for (let i = 1; i < members.length; i++) {
        const c = candidateById.get(members[i].id)!;
        if (comparePriorityDesc(c, rep) < 0) rep = c;
      }
      incomingGroups.push({
        startTime: onsetTime,
        endTime: groupEndTime(members),
        notes: members,
        representative: rep,
        isHold: members.some((m) => m.type === 'hold' && m.length > 0),
      });
    }

    // Guarantee incoming independent count never exceeds maxTouchGroups (safety guard).
    while (incomingGroups.length > maxTouchGroups) {
      let weakestIdx = 0;
      for (let i = 1; i < incomingGroups.length; i++) {
        if (comparePriorityDesc(incomingGroups[weakestIdx].representative, incomingGroups[i].representative) < 0) {
          weakestIdx = i;
        }
      }
      const dropped = incomingGroups.splice(weakestIdx, 1)[0];
      for (const m of dropped.notes) droppedIds.add(m.id);
    }

    // Free active hold thumbs until `activeHoldGroups.length + incomingGroups.length <= maxTouchGroups`.
    while (activeHoldGroups.length + incomingGroups.length > maxTouchGroups && activeHoldGroups.length > 0) {
      const { idx, canStayHold } = pickBestVictimIndex(onsetTime);
      if (canStayHold) {
        releaseHoldGroup(idx, onsetTime, true);
      } else {
        // Find weakest incoming group
        let weakestIncomingIdx = 0;
        for (let k = 1; k < incomingGroups.length; k++) {
          if (comparePriorityDesc(incomingGroups[weakestIncomingIdx].representative, incomingGroups[k].representative) < 0) {
            weakestIncomingIdx = k;
          }
        }
        const activeRep = activeHoldGroups[idx].representative;
        const incRep = incomingGroups[weakestIncomingIdx].representative;
        if (comparePriorityDesc(activeRep, incRep) > 0) {
          // Active hold is musically stronger than incoming group -> drop incoming group to preserve the hold
          const dropped = incomingGroups.splice(weakestIncomingIdx, 1)[0];
          for (const m of dropped.notes) droppedIds.add(m.id);
        } else {
          // Active hold is weaker -> drop active hold
          releaseHoldGroup(idx, onsetTime, false);
        }
      }
    }

    // Register any new hold touch groups as active.
    for (const g of incomingGroups) {
      if (g.isHold) {
        activeHoldGroups.push(g);
      }
    }
  }

  return droppedIds.size > 0 ? working.filter((n) => !droppedIds.has(n.id)) : working;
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

  // For pitched stems, prune acoustic harmonic overtones and enforce monophonic bass purity
  const cleanEvents = isDrum
    ? deduped
    : pruneHarmonicsAndOvertones(deduped as RawPitchedEvent[], stem);

  const candidates: CandidateNote[] = [];
  let seq = 0;

  for (let i = 0; i < cleanEvents.length; i++) {
    const ev = cleanEvents[i];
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

  // 1) Enforce at most ONE hold note per onset cluster:
  // If multiple notes in a cluster were holds, keep the single strongest note as a hold,
  // demoting secondary simultaneous chord notes to taps to prevent confusing multi-hold clutter.
  const candidatesBySpot = new Map<number, CandidateNote[]>();
  for (const c of candidates) {
    const arr = candidatesBySpot.get(c.spotTime);
    if (arr) arr.push(c);
    else candidatesBySpot.set(c.spotTime, [c]);
  }
  for (const clusterNotes of candidatesBySpot.values()) {
    const holds = clusterNotes.filter((c) => c.type === 'hold');
    if (holds.length > 1) {
      let bestHold = holds[0];
      for (let i = 1; i < holds.length; i++) {
        if (comparePriorityDesc(holds[i], bestHold) < 0) {
          bestHold = holds[i];
        }
      }
      for (const h of holds) {
        if (h !== bestHold) {
          h.type = 'tap';
          h.length = 0;
        }
      }
    }
  }

  // 2) Sequential hold trimming: ensure no two holds overlap in time on the highway.
  // When a subsequent hold begins, trim the earlier hold's tail to end cleanly with collisionGap.
  // If too close to both be holds (gap < holdMinMs), keep the stronger hold and demote the other to a tap.
  const holdCandidates = candidates
    .filter((c) => c.type === 'hold' && c.length > 0)
    .sort((a, b) => a.spotTime - b.spotTime);

  const gapSec = config.collisionGapMs / 1000;
  const minHoldSec = config.holdMinMs / 1000;

  for (let i = 0; i < holdCandidates.length; i++) {
    const cur = holdCandidates[i];
    if (cur.type !== 'hold' || cur.length <= 0) continue;

    for (let j = i + 1; j < holdCandidates.length; j++) {
      const nextHold = holdCandidates[j];
      if (nextHold.type !== 'hold' || nextHold.length <= 0) continue;
      if (nextHold.spotTime >= cur.spotTime + cur.length + gapSec - 1e-4) {
        break;
      }

      const maxEnd = nextHold.spotTime - gapSec;
      const trimmedLen = snapHoldTailBackward(spots, cur.spotTime, maxEnd, minHoldSec);
      if (trimmedLen !== null && trimmedLen >= minHoldSec - 1e-4) {
        cur.length = trimmedLen;
        break;
      } else {
        if (comparePriorityDesc(nextHold, cur) < 0) {
          cur.type = 'tap';
          cur.length = 0;
          break;
        } else {
          nextHold.type = 'tap';
          nextHold.length = 0;
          // nextHold was demoted to tap; continue checking later holds against cur
        }
      }
    }
  }

  // Score riffs & repeated bar-rhythm grooves BEFORE density trimming so repeats/riffs survive intact.
  annotateRiffsAndGroupRepeats(candidates);

  // Cluster simultaneous notes by beat line (spotTime) so 3+ note chords count as 1 strike and stay intact.
  const allClusters = clusterByOnset(candidates);

  // Micro outer-16th cleanup:
  // Stray outer 16ths (subIndex 1 or 3) are pruned unless part of an intentional riff or recurring groove.
  const microFilteredClusters = allClusters.filter((cl) => {
    if (explicitBeatCap) return true;
    if (cl.subIndex !== 1 && cl.subIndex !== 3) return true;
    return cl.representative.riffScore >= 3 || cl.representative.repeatRhythmWeight >= 0.5;
  });

  // Enforce minimum 115ms pacing between consecutive non-riff strikes to prevent machine-gun jitter
  const pacedClusters: OnsetCluster[] = [];
  for (const cl of microFilteredClusters) {
    const prev = pacedClusters[pacedClusters.length - 1];
    if (prev && cl.spotTime - prev.spotTime < 0.115) {
      const isRiffRun = prev.representative.riffScore >= 3 && cl.representative.riffScore >= 3;
      if (!isRiffRun) {
        if (comparePriorityDesc(cl.representative, prev.representative) < 0) {
          pacedClusters[pacedClusters.length - 1] = cl;
        }
        continue;
      }
    }
    pacedClusters.push(cl);
  }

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
  for (const cl of pacedClusters) {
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
  const resolved = resolveLaneCollisions(
    afterGroupNotes,
    config.laneCount,
    config.collisionGapMs,
    spots,
    config.holdMinMs
  );

  resolved.sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane || a.rawOrder - b.rawOrder);
  const candidateById = new Map<string, CandidateNote>();
  const chartNotes: ChartNote[] = resolved.map((c) => {
    candidateById.set(c.id, c);
    return {
      id: c.id,
      stem: c.stem,
      spotTime: c.spotTime,
      lane: c.lane,
      type: c.type,
      length: c.type === 'hold' ? c.length : 0,
    };
  });

  if (chartNotes.length < config.minStemEvents) return [];

  // Enforce mobile two-thumb group rule (1–2 ungrouped; 3+ on the same beat line merge closest adjacent pair into a chord bar)
  const grouped = enforceMobileGroupLimit(chartNotes, config.maxTouchGroups);

  // Enforce mobile two-thumb active-hold budget across all instants (staggered holds & taps during active holds):
  // trim older/weaker hold tail -> convert to tap -> drop only as last resort.
  return enforceActiveTouchBudget(
    grouped,
    candidateById,
    spots,
    config.maxTouchGroups,
    config.collisionGapMs,
    config.holdMinMs
  );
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
