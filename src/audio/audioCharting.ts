/**
 * Bridges the app to the audio-driven chart engines: decodes each stem, charts in
 * a worker, and falls back to the analysis-only chart wherever audio is unusable.
 */
import type { SongChartInput, SongChartResult } from '../game/charter';
import type { SourceEvent } from '../game/charter/common';
import { HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from '../game/types';
import type { AudioSourceData } from './zipLoader';

/** Bump when the engines change so saved library tracks get re-charted. */
export const CHARTER_VERSION = 2;

const SAMPLE_RATE = 22050;

async function decodeMono(source: AudioSourceData): Promise<Float32Array> {
  const bytes = source instanceof ArrayBuffer ? source.slice(0) : await source.arrayBuffer();
  // An offline context resamples on decode and needs no user gesture.
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const audio = await ctx.decodeAudioData(bytes);
  const mono = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i] / audio.numberOfChannels;
  }
  return mono;
}

async function runCharter(input: SongChartInput): Promise<SongChartResult> {
  try {
    const { default: CharterWorker } = await import('../game/charter/worker.ts?worker&inline');
    const worker = new CharterWorker();
    try {
      return await new Promise<SongChartResult>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<{ result?: SongChartResult; error?: string }>) =>
          e.data.result ? resolve(e.data.result) : reject(new Error(e.data.error));
        worker.onerror = () => reject(new Error('Chart worker failed.'));
        worker.postMessage(input);
      });
    } finally {
      worker.terminate();
    }
  } catch {
    // Workers blocked (strict CSP, old webview): chart on the main thread instead.
    const { chartSongFromAudio } = await import('../game/charter');
    return chartSongFromAudio(input);
  }
}

export async function applyAudioCharts(
  song: HighwaySong,
  audio: Partial<Record<StemId, AudioSourceData>>,
  events: Partial<Record<StemId, SourceEvent[]>>,
  laneCount: LaneCount
): Promise<HighwaySong> {
  if (typeof OfflineAudioContext === 'undefined') return song;
  const pcm: Partial<Record<StemId, Float32Array>> = {};
  for (const stem of SPATIAL_STEM_ORDER) {
    const source = audio[stem];
    if (!source) continue;
    try {
      pcm[stem] = await decodeMono(source);
    } catch {
      // Undecodable stem: it keeps its analysis-only chart.
    }
  }
  if (!Object.keys(pcm).length) return song;

  try {
    const result = await runCharter({
      pcm,
      events,
      bpm: song.bpm,
      downbeats: song.downbeats,
      duration: song.duration,
      laneCount,
    });
    const stems = { ...song.stems };
    for (const stem of SPATIAL_STEM_ORDER) {
      const notes = result.stems[stem];
      if (notes) stems[stem] = notes;
    }
    if (!SPATIAL_STEM_ORDER.some((stem) => stems[stem].length)) return song;
    return {
      ...song,
      stems,
      nativeLaneCount: laneCount,
      ...(result.beats.length ? { beats: result.beats, downbeats: result.downbeats, bpm: result.bpm } : {}),
      charterVersion: CHARTER_VERSION,
    };
  } catch (err) {
    console.warn('Audio charting failed; keeping the analysis chart.', err);
    return song;
  }
}
