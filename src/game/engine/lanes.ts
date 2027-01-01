/** Which stems have a highway. */
import { HighwaySong, LANE_COUNT, SPATIAL_STEM_ORDER, StemId } from '../types';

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

/** Clamps a charted lane index into the 4-lane highway range (0..3). */
export function clampLane(rawLane: number): number {
  return Math.max(0, Math.min(LANE_COUNT - 1, rawLane));
}
