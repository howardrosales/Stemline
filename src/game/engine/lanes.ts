/** Which stems have a highway, and where a charted lane lands on screen. */
import { EngineState, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from '../types';

export function getAvailableStems(song: HighwaySong): StemId[] {
  return SPATIAL_STEM_ORDER.filter((stem) => song.stems[stem].length > 0);
}

/**
 * Rule from charting-rules.md:
 * Spawn = busiest stem within the first section that has events.
 */
export function getSpawnStem(song: HighwaySong): StemId {
  const available = getAvailableStems(song);
  if (available.length === 0) return 'drums';

  for (const section of song.sections) {
    let bestStem: StemId | null = null;
    let bestCount = 0;
    for (const stem of available) {
      const count = song.stems[stem].filter(
        (n) => n.spotTime >= section.start && n.spotTime < section.end
      ).length;
      if (count > bestCount) {
        bestCount = count;
        bestStem = stem;
      }
    }
    if (bestStem) return bestStem;
  }

  return available[0];
}

export function getEffectiveLane(
  rawLane: number,
  laneCount: LaneCount,
  nativeLaneCount: LaneCount = 5
): number {
  const clamped = Math.max(0, Math.min(nativeLaneCount - 1, rawLane));
  if (nativeLaneCount === laneCount) {
    return clamped;
  }
  if (nativeLaneCount === 4 && laneCount === 5) {
    // Symmetrical 4 -> 5 expansion preserving left-to-right order
    return clamped >= 2 ? clamped + 1 : clamped;
  }
  // Clean 5 -> 4 remap preserving left-to-right spatial order
  if (clamped <= 1) return clamped;
  if (clamped === 2) return 1;
  return clamped - 1;
}

/** `getEffectiveLane` for the lane layout the player currently has on screen. */
export function screenLane(state: EngineState, rawLane: number): number {
  return getEffectiveLane(rawLane, state.laneCount, state.song.nativeLaneCount);
}
