/**
 * Pitch / drum class -> lane (charting-rules.md §2.4).
 *
 * The audio engines lay lanes out their own way (`../drums`, `../pitched`);
 * this is the mapping for charts built from the transcription alone.
 */
import type { LaneCount } from '../../types';
import { percentile } from '../common';
import type { AnalysisJson, PitchBounds } from './types';

/** One pitch -> lane scale shared by all pitched stems. */
export function computeGlobalPitchBounds(analysis: AnalysisJson): PitchBounds {
  const pitches: number[] = [];
  for (const stem of ['bass', 'guitar', 'piano', 'other'] as const) {
    for (const ev of analysis.events[stem] ?? []) {
      if (Number.isFinite(ev.pitch)) pitches.push(ev.pitch);
    }
  }
  if (pitches.length < 4) return { minPitch: 36, maxPitch: 76 };

  const p05 = percentile(pitches, 0.05);
  const p95 = percentile(pitches, 0.95);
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
  laneCount: LaneCount,
): number {
  const span = Math.max(1, maxPitch - minPitch);
  const norm = Math.max(0, Math.min(0.9999, (pitch - minPitch) / span));
  return Math.floor(norm * laneCount);
}

/** Left-to-right position [0..1) of a drum class across the highway. */
function drumPosition(drumClass: number): number {
  if (drumClass === 35 || drumClass === 36) return 0.08; // kick
  if (drumClass === 41 || drumClass === 43 || drumClass === 45) return 0.3; // low toms
  if ([37, 38, 39, 40].includes(drumClass)) return 0.36; // snare
  if (drumClass === 47 || drumClass === 48 || drumClass === 50) return 0.56; // high toms
  if (drumClass === 42 || drumClass === 44 || drumClass === 46) return 0.85; // hi-hat
  if (drumClass >= 49 && drumClass <= 59) return 0.92; // cymbals
  if (drumClass >= 0 && drumClass <= 12) return drumClass / 12;
  return Math.max(0, Math.min(0.9999, (drumClass - 35) / 28));
}

export function mapDrumClassToLane(drumClass: number, laneCount: LaneCount): number {
  const lane = Math.floor(drumPosition(drumClass) * laneCount);
  return Math.min(laneCount - 1, Math.max(0, lane));
}
