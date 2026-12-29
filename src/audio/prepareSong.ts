/** The CPU part of importing a song that needs no audio. Runs in a worker. */
import { AnalysisJson, buildChartFromAnalysis } from '../game/charting';
import { makeTwoThumbPlayable } from '../game/twoThumbs';
import type { HighwaySong, LaneCount } from '../game/types';
import { unpackChart } from '../library/sharedChart';

export interface PrepareSongInput {
  analysis: AnalysisJson;
  /** A finished chart that travelled with the song, unchecked. */
  carried: unknown;
  identity: { id: string; title: string };
  laneCount: LaneCount;
}

export interface PreparedSong {
  song: HighwaySong;
  /** True when the sharer's chart was used, so the audio only needs measuring. */
  charted: boolean;
}

export function prepareSong({ analysis, carried, identity, laneCount }: PrepareSongInput): PreparedSong {
  const base = buildChartFromAnalysis(analysis, { ...identity, config: { laneCount } });
  const chart = unpackChart(carried);
  return chart
    ? { song: makeTwoThumbPlayable({ ...base, ...chart }), charted: true }
    : { song: base, charted: false };
}
