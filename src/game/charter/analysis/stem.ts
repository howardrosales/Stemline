/** The charting pipeline for one stem, from raw transcription to playable notes. */
import { enforceMobileGroupLimit } from '../../engine';
import type { ChartNote, StemId } from '../../types';
import { buildCandidates } from './candidates';
import { resolveLaneCollisions } from './collisions';
import { thinToDensity } from './density';
import { dedupeRawEvents, pruneHarmonicsAndOvertones } from './events';
import { keepOneHoldPerSpot, trimSequentialHolds } from './holds';
import { annotateRiffsAndGroupRepeats } from './patterns';
import { clusterByOnset } from './priority';
import { enforceActiveTouchBudget } from './touchBudget';
import type { CandidateNote, ChartContext, RawDrumEvent, RawPitchedEvent } from './types';

/** Dedupes, then (pitched only) prunes overtones and keeps the bass monophonic. */
function cleanEvents(
  stem: StemId,
  rawEvents: readonly (RawDrumEvent | RawPitchedEvent)[],
  dedupeMs: number,
): readonly (RawDrumEvent | RawPitchedEvent)[] {
  if (stem === 'drums') {
    return dedupeRawEvents(rawEvents as readonly RawDrumEvent[], (e) => e.class, dedupeMs);
  }
  const pitched = rawEvents as readonly RawPitchedEvent[];
  return pruneHarmonicsAndOvertones(
    dedupeRawEvents(pitched, (e) => e.pitch, dedupeMs),
    stem,
  );
}

function toChartNote(c: CandidateNote): ChartNote {
  return {
    id: c.id,
    stem: c.stem,
    spotTime: c.spotTime,
    lane: c.lane,
    type: c.type,
    length: c.type === 'hold' ? c.length : 0,
  };
}

export function chartSingleStem(
  stem: StemId,
  rawEvents: readonly (RawDrumEvent | RawPitchedEvent)[],
  stemEnergy: readonly number[] | undefined,
  context: ChartContext,
): ChartNote[] {
  if (rawEvents.length === 0) return [];
  const { spots, config } = context;

  const events = cleanEvents(stem, rawEvents, config.dedupeMs);
  const candidates = buildCandidates(stem, events, stemEnergy, context);
  keepOneHoldPerSpot(candidates);
  trimSequentialHolds(candidates, spots, config);
  // Score riffs and repeated grooves BEFORE density trimming so they survive intact.
  annotateRiffsAndGroupRepeats(candidates);

  const thinned = thinToDensity(clusterByOnset(candidates), context);
  const resolved = resolveLaneCollisions(
    thinned,
    config.laneCount,
    config.collisionGapMs,
    spots,
    config.holdMinMs,
  ).sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane || a.rawOrder - b.rawOrder);

  if (resolved.length < config.minStemEvents) return [];

  // Two thumbs on one instant: 3+ notes merge the closest pair into a chord bar.
  const grouped = enforceMobileGroupLimit(resolved.map(toChartNote), config.maxTouchGroups);
  // Two thumbs over time: holds still ringing when new notes arrive.
  const candidateById = new Map(resolved.map((c) => [c.id, c]));
  return enforceActiveTouchBudget(grouped, candidateById, spots, config);
}
