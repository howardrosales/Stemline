/**
 * The two density signals an analysis carries: song structure (SongFormer
 * sections) and per-beat stem energy.
 */
import type { SongSection } from '../../types';
import { DEFAULT_CHART_CONFIG } from './config';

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
  verseMultiplier = DEFAULT_CHART_CONFIG.verseSectionMultiplier,
): number {
  const section = sections.find((s) => time >= s.start && time < s.end);
  if (!section) return 1.0;
  switch (section.label) {
    case 'silence':
      return 0;
    case 'intro':
    case 'bridge':
    case 'outro':
      return reducedMultiplier;
    case 'verse':
      return Math.min(1.0, Math.max(reducedMultiplier, verseMultiplier));
    case 'pre-chorus':
      return Math.min(1.0, (Math.min(1.0, verseMultiplier) + 1.0) * 0.5);
    default:
      return 1.0;
  }
}

/**
 * Looks up normalized per-beat stem RMS energy [0..1] for `spotTime`.
 * Returns `1.0` when `stemEnergy` is absent or empty (backwards compatible).
 */
export function getStemEnergyAtTime(
  rawBeats: readonly number[],
  stemEnergyForStem: readonly number[] | undefined,
  spotTime: number,
): number {
  if (!stemEnergyForStem || stemEnergyForStem.length === 0 || rawBeats.length === 0) {
    return 1.0;
  }
  // Last beat at or just after `spotTime`.
  let lo = 0;
  let hi = Math.min(rawBeats.length, stemEnergyForStem.length) - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rawBeats[mid] <= spotTime + 0.03) lo = mid;
    else hi = mid - 1;
  }
  const value = stemEnergyForStem[lo];
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1.0;
}
