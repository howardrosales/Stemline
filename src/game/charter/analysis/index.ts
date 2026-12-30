/**
 * Analysis-only charting: turns a Stemline analysis.json into a playable
 * HighwaySong without any audio.
 *
 * The fallback beside the audio-driven engines in `..`, used when a stem has no
 * audio or cannot be decoded.
 */
import {
  HighwaySong,
  SPATIAL_STEM_ORDER,
  type ChartNote,
  type SongSection,
  type StemId,
} from '../../types';
import { ChartConfig, DEFAULT_CHART_CONFIG } from './config';
import { buildSnapGrid, computeBeatToGroupStartMap } from './grid';
import { computeGlobalPitchBounds } from './lanes';
import { chartSingleStem } from './stem';
import type { AnalysisJson, ChartContext } from './types';

export { DEFAULT_CHART_CONFIG, type ChartConfig } from './config';
export { computeGlobalPitchBounds, mapDrumClassToLane, mapPitchToLane } from './lanes';
export { getStemEnergyAtTime, getStructureMultiplier } from './sections';
export type { AnalysisJson, RawDrumEvent, RawPitchedEvent } from './types';

export interface BuildChartOptions {
  id?: string;
  title?: string;
  config?: Partial<ChartConfig>;
}

/** Sanitizes the analysis and measures everything the stems share. */
function createContext(
  analysis: AnalysisJson,
  overrides: Partial<ChartConfig>,
): { context: ChartContext; bpm: number; beats: number[]; downbeats: number[] } {
  const config: ChartConfig = { ...DEFAULT_CHART_CONFIG, ...overrides };
  const duration = Math.max(0.5, Number(analysis.duration) || 0);
  const bpm =
    Number.isFinite(analysis.bpm) && analysis.bpm > 0 ? Math.round(analysis.bpm * 100) / 100 : 120;
  const valid = (list: unknown): number[] =>
    (Array.isArray(list) ? (list as number[]) : []).filter((t) => Number.isFinite(t) && t >= 0);
  const rawBeats = valid(analysis.beats);
  const downbeats = valid(analysis.downbeats).sort((a, b) => a - b);
  const { spots, normalizedBeats } = buildSnapGrid(rawBeats, downbeats, bpm, duration);

  const context: ChartContext = {
    spots,
    rawBeats,
    downbeats,
    beatToGroupStart: computeBeatToGroupStartMap(normalizedBeats, downbeats),
    sections: Array.isArray(analysis.sections) ? analysis.sections : [],
    pitchBounds: computeGlobalPitchBounds(analysis),
    duration,
    config,
    explicitBeatCap: overrides.maxEventsPerBeat !== undefined,
    explicitGroupCap: overrides.maxEventsPerGroup !== undefined,
    fallbackBarSec: Math.max(0.8, Math.min(4.0, (60 / bpm) * 4)),
  };
  return { context, bpm, beats: normalizedBeats, downbeats };
}

/** Full pipeline: raw analysis.json -> playable HighwaySong. */
export function buildChartFromAnalysis(
  analysis: AnalysisJson,
  options: BuildChartOptions = {},
): HighwaySong {
  const { context, bpm, beats, downbeats } = createContext(analysis, options.config ?? {});
  const { duration, config } = context;

  const chart = (stem: StemId): ChartNote[] =>
    chartSingleStem(stem, analysis.events?.[stem] ?? [], analysis.stemEnergy?.[stem], context);
  const stems: Record<StemId, ChartNote[]> = {
    drums: chart('drums'),
    bass: chart('bass'),
    guitar: chart('guitar'),
    piano: chart('piano'),
    other: chart('other'),
  };
  for (const stem of SPATIAL_STEM_ORDER) {
    if (stems[stem].length < config.minStemEvents) stems[stem] = [];
  }

  return {
    id: options.id ?? `imported-${Date.now()}`,
    title: options.title ?? 'Imported Track',
    bpm,
    duration,
    nativeLaneCount: config.laneCount,
    beats,
    downbeats,
    sections: context.sections as SongSection[],
    stems,
  };
}
