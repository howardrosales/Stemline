/**
 * Tuning values for the analysis-only chart engine.
 *
 * All [pending] charting-rules.md tuning values live in one place so they can be
 * tuned against real songs without touching logic.
 */
import type { LaneCount } from '../../types';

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
  /** Target meso strike rate per bar (strikes/sec) to scale bar budgets on fast tempos. */
  targetGroupDensityPerSec: number;
  /** Contiguous single-line riff budget per full-energy bar (e.g. an 8th-note bar riff). */
  riffEventsPerGroup: number;
  /** Multiplier for intro / bridge / outro (chorus never raises above 1.0). */
  reducedSectionMultiplier: number;
  /** Multiplier for verse sections, to contrast against chorus peaks. */
  verseSectionMultiplier: number;
  /** Minimum stem beat RMS energy [0..1] to chart a note when stemEnergy is present. */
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
  verseSectionMultiplier: 0.8,
  minStemBeatEnergy: 0.16,
  minStemEvents: 1,
  maxTouchGroups: 2,
};
