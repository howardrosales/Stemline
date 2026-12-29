/**
 * Bridges the app to the audio-driven chart engines: decodes each stem, charts in
 * a worker, and falls back to the analysis-only chart wherever audio is unusable.
 */
import type { SongChartInput, SongChartResult } from '../game/charter';
import type { SourceEvent } from '../game/charter/common';
import { applyBounds } from '../game/songBounds';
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

async function decodeAll(
  audio: Partial<Record<StemId, AudioSourceData>>,
  backing: AudioSourceData | undefined
): Promise<{ pcm: Partial<Record<StemId, Float32Array>>; backing?: Float32Array }> {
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
  let vocals: Float32Array | undefined;
  if (backing) {
    try {
      vocals = await decodeMono(backing);
    } catch {
      // Without vocals the start and end come from the instruments alone.
    }
  }
  return { pcm, backing: vocals };
}

/**
 * Start and end for a chart that is already made (saved or shared earlier):
 * measures the audio, then drops notes that sit in the noise around the song.
 */
export async function measureSongBounds(
  song: HighwaySong,
  audio: Partial<Record<StemId, AudioSourceData>>,
  backingAudio?: AudioSourceData
): Promise<HighwaySong> {
  if (typeof OfflineAudioContext === 'undefined') return song;
  const { pcm, backing } = await decodeAll(audio, backingAudio);
  if (!Object.keys(pcm).length) return song;
  try {
    const result = await runCharter({
      pcm,
      backing,
      sections: song.sections,
      events: {},
      bpm: song.bpm,
      downbeats: [],
      duration: song.duration,
      laneCount: song.nativeLaneCount ?? 5,
      measureOnly: true,
    });
    return applyBounds(song, result.bounds);
  } catch (err) {
    console.warn('Could not measure where the song starts and ends.', err);
    return song;
  }
}

export async function applyAudioCharts(
  song: HighwaySong,
  audio: Partial<Record<StemId, AudioSourceData>>,
  events: Partial<Record<StemId, SourceEvent[]>>,
  laneCount: LaneCount,
  backingAudio?: AudioSourceData
): Promise<HighwaySong> {
  if (typeof OfflineAudioContext === 'undefined') return song;
  const { pcm, backing } = await decodeAll(audio, backingAudio);
  if (!Object.keys(pcm).length) return song;

  try {
    const result = await runCharter({
      pcm,
      events,
      bpm: song.bpm,
      downbeats: song.downbeats,
      duration: song.duration,
      laneCount,
      backing,
      sections: song.sections,
    });
    const stems = { ...song.stems };
    for (const stem of SPATIAL_STEM_ORDER) {
      const notes = result.stems[stem];
      if (notes) stems[stem] = notes;
    }
    if (!SPATIAL_STEM_ORDER.some((stem) => stems[stem].length)) return song;
    const charted: HighwaySong = {
      ...song,
      stems,
      nativeLaneCount: laneCount,
      ...(result.beats.length ? { beats: result.beats, downbeats: result.downbeats, bpm: result.bpm } : {}),
      charterVersion: CHARTER_VERSION,
    };
    return applyBounds(charted, result.bounds);
  } catch (err) {
    console.warn('Audio charting failed; keeping the analysis chart.', err);
    return song;
  }
}
