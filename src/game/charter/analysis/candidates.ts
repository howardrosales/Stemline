/** Turns cleaned transcription events into candidate notes on the snap grid. */
import type { StemId } from '../../types';
import { barPosition, findNearestSpot } from './grid';
import { snapHoldLengthToGrid, type Sustain } from './holds';
import { mapDrumClassToLane, mapPitchToLane } from './lanes';
import { getStemEnergyAtTime, getStructureMultiplier } from './sections';
import type { CandidateNote, ChartContext, RawDrumEvent, RawPitchedEvent, SnapSpot } from './types';

/** Section multiplier at a time, using this chart's configured reductions. */
export function sectionMultiplier(context: ChartContext, time: number): number {
  const { sections, config } = context;
  return getStructureMultiplier(
    sections,
    time,
    config.reducedSectionMultiplier,
    config.verseSectionMultiplier,
  );
}

/** Tambourine, cowbell, vibraslap, shakers, congas and the like have no drum lane. */
const isHandPercussion = (cls: number) => cls === 54 || cls === 56 || cls === 58 || (cls >= 60 && cls <= 81);

/** Drums never hold; pitched notes are sized from their release. */
function sustainFor(
  isDrum: boolean,
  ev: RawDrumEvent | RawPitchedEvent,
  spot: SnapSpot,
  context: ChartContext,
): Sustain {
  if (isDrum) return { type: 'tap', length: 0 };
  const { offset, onset } = ev as RawPitchedEvent;
  const { spots, duration, config } = context;
  return snapHoldLengthToGrid(spots, spot.time, onset, offset ?? onset, duration, config);
}

/**
 * Keeps the events that are inside the song, close to a grid line, outside
 * silence and audible in the stem, each with its bar position and mapped lane.
 */
export function buildCandidates(
  stem: StemId,
  events: readonly (RawDrumEvent | RawPitchedEvent)[],
  stemEnergy: readonly number[] | undefined,
  context: ChartContext,
): CandidateNote[] {
  const { spots, rawBeats, downbeats, beatToGroupStart, pitchBounds, duration, config } = context;
  const isDrum = stem === 'drums';
  const candidates: CandidateNote[] = [];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!Number.isFinite(ev.onset) || ev.onset < 0 || ev.onset >= duration) continue;
    if (isDrum && isHandPercussion((ev as RawDrumEvent).class)) continue;

    const { spot, distMs } = findNearestSpot(spots, ev.onset, 0.004);
    if (distMs > config.snapToleranceMs) continue;
    if (spot.time >= duration) continue;
    if (sectionMultiplier(context, spot.time) <= 0) continue;

    // Bleed gate: drop stray quiet transcription notes where the stem is practically silent.
    const beatEnergy = getStemEnergyAtTime(rawBeats, stemEnergy, spot.time);
    if (beatEnergy < config.minStemBeatEnergy) continue;

    const { groupIndex, posStrength, barSlot } = barPosition(spot, downbeats, beatToGroupStart);
    const pitchOrClass = isDrum ? (ev as RawDrumEvent).class : (ev as RawPitchedEvent).pitch;
    const { minPitch, maxPitch } = pitchBounds;
    const lane = isDrum
      ? mapDrumClassToLane(pitchOrClass, config.laneCount)
      : mapPitchToLane(pitchOrClass, minPitch, maxPitch, config.laneCount);
    const { type, length } = sustainFor(isDrum, ev, spot, context);

    candidates.push({
      id: `${stem}_${candidates.length + 1}`,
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
  return candidates;
}
