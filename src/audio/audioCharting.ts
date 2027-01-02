/**
 * Bridges the app to the audio-driven chart engines: decodes each stem, charts in
 * a worker, and falls back to the analysis-only chart wherever audio is unusable.
 */
import { beforeHeavyStep, createLock, createSlicer, whenNotPlaying } from '../background/pacing';
import { runInWorker, WorkerCrashed, WorkerUnavailable } from '../background/workerJob';
import type { SongChartInput, SongChartResult } from '../game/charter';
import type { AnalysisJson } from '../game/charting';
import type { SourceEvent } from '../game/charter/common';
import { applyBounds } from '../game/songBounds';
import { HighwaySong, SongSection, SPATIAL_STEM_ORDER, StemId } from '../game/types';
import { AudioSourceData, BACKING_IDS, BackingTracks } from '../model/bundle';

import { CHARTER_VERSION, CHART_REVISION } from '../game/charter/charterVersion';

const SAMPLE_RATE = 22050;
/** Samples mixed between chances to yield. */
const MIX_CHUNK = 32_768;
/** One song is charted at a time: its audio is large. */
const exclusive = createLock();

type Pcm = Partial<Record<StemId, Float32Array>>;
interface Decoded {
  pcm: Pcm;
  backing?: BackingTracks<Float32Array>;
}

async function decodeMono(source: AudioSourceData): Promise<Float32Array> {
  await beforeHeavyStep();
  const bytes = source instanceof ArrayBuffer ? source.slice(0) : await source.arrayBuffer();
  // An offline context resamples on decode and needs no user gesture.
  const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const audio = await ctx.decodeAudioData(bytes);
  const mono = new Float32Array(audio.length);
  const pause = createSlicer();
  const channels = audio.numberOfChannels;
  const data = Array.from({ length: channels }, (_, c) => audio.getChannelData(c));
  // Stereo (the usual case) is mixed in one pass: the same result in half the work.
  const [left, right] = data;
  for (let start = 0; start < mono.length; start += MIX_CHUNK) {
    const end = Math.min(mono.length, start + MIX_CHUNK);
    if (channels === 2) {
      for (let i = start; i < end; i++) mono[i] = (left[i] + right[i]) * 0.5;
    } else {
      for (const channel of data) for (let i = start; i < end; i++) mono[i] += channel[i] / channels;
    }
    await pause();
  }
  return mono;
}

/**
 * Charts in a worker. The audio is transferred, not copied, so `reload` decodes
 * it again in the rare case the worker dies holding it.
 */
async function runCharter(input: SongChartInput, reload: () => Promise<Decoded>): Promise<SongChartResult> {
  try {
    await beforeHeavyStep();
    const audio = [...Object.values(input.pcm), ...Object.values(input.backing ?? {})].flatMap((a) =>
      a ? [a.buffer as ArrayBuffer] : []
    );
    return await runInWorker<SongChartResult>(
      async () => (await import('../game/charter/worker.ts?worker&inline')).default,
      input,
      audio
    );
  } catch (err) {
    // An error from the charter itself would only happen again.
    if (!(err instanceof WorkerUnavailable || err instanceof WorkerCrashed)) throw err;
    // Workers blocked (strict CSP, old webview): chart on the main thread instead.
    // That freezes the page for seconds, so never during a run.
    const retry = err instanceof WorkerCrashed ? { ...input, ...(await reload()) } : input;
    const { chartSongFromAudio } = await import('../game/charter');
    await whenNotPlaying();
    return chartSongFromAudio(retry);
  }
}

async function decodeAll(
  audio: Partial<Record<StemId, AudioSourceData>>,
  backingTracks: BackingTracks | undefined
): Promise<Decoded> {
  const pcm: Pcm = {};
  for (const stem of SPATIAL_STEM_ORDER) {
    const source = audio[stem];
    if (!source) continue;
    try {
      pcm[stem] = await decodeMono(source);
    } catch {
      // Undecodable stem: it keeps its analysis-only chart.
    }
  }
  const backing: BackingTracks<Float32Array> = {};
  for (const id of BACKING_IDS) {
    const source = backingTracks?.[id];
    if (!source) continue;
    try {
      backing[id] = await decodeMono(source);
    } catch {
      // Without it the start and end come from the rest of the audio.
    }
  }
  return { pcm, backing };
}

/**
 * Start and end for a chart that is already made (saved or shared earlier):
 * measures the audio, then drops notes that sit in the noise around the song.
 */
export async function measureSongBounds(
  song: HighwaySong,
  audio: Partial<Record<StemId, AudioSourceData>>,
  backingTracks?: BackingTracks,
  /** SongFormer's silence spans from analysis.json. */
  silences?: SongSection[]
): Promise<HighwaySong> {
  if (typeof OfflineAudioContext === 'undefined') return song;
  return exclusive(async () => {
    const reload = () => decodeAll(audio, backingTracks);
    const { pcm, backing } = await reload();
    if (!Object.keys(pcm).length) return song;
    try {
      const result = await runCharter(
        {
          pcm,
          backing,
          sections: song.sections,
          silences,
          events: {},
          bpm: song.bpm,
          downbeats: [],
          duration: song.duration,
          measureOnly: true,
        },
        reload
      );
      return applyBounds(song, result.bounds);
    } catch (err) {
      console.warn('Could not measure where the song starts and ends.', err);
      return song;
    }
  });
}

export type ModelTiming = Pick<AnalysisJson, 'bpm' | 'beats' | 'downbeats' | 'candidates' | 'heardSilence'>;

export async function applyAudioCharts(
  song: HighwaySong,
  audio: Partial<Record<StemId, AudioSourceData>>,
  events: Partial<Record<StemId, SourceEvent[]>>,
  backingTracks?: BackingTracks,
  /** The beat model's own output. A charted song's beats are not it. */
  timing?: ModelTiming
): Promise<HighwaySong> {
  if (typeof OfflineAudioContext === 'undefined') return song;
  return exclusive(async () => {
    const reload = () => decodeAll(audio, backingTracks);
    const { pcm, backing } = await reload();
    if (!Object.keys(pcm).length) return song;

    try {
      const result = await runCharter(
        {
          pcm,
          events,
          candidates: timing?.candidates,
          bpm: timing?.bpm ?? song.bpm,
          beats: timing?.beats,
          downbeats: timing?.downbeats ?? song.downbeats,
          duration: song.duration,
          backing,
          sections: song.sections,
          silences: timing?.heardSilence,
        },
        reload
      );
      if (result.grid) console.info(`[charter] "${song.title}": beat grid from the ${result.grid === 'model' ? 'beat model' : 'audio'}, ${result.bpm} BPM`);
      const stems = { ...song.stems };
      for (const stem of SPATIAL_STEM_ORDER) {
        const notes = result.stems[stem];
        if (notes) stems[stem] = notes;
      }
      if (!SPATIAL_STEM_ORDER.some((stem) => stems[stem].length)) return song;
      const charted: HighwaySong = {
        ...song,
        stems,
        ...(result.beats.length ? { beats: result.beats, downbeats: result.downbeats, bpm: result.bpm } : {}),
        charterVersion: CHARTER_VERSION,
        chartRevision: CHART_REVISION,
      };
      return applyBounds(charted, result.bounds);
    } catch (err) {
      console.warn('Audio charting failed; keeping the analysis chart.', err);
      return song;
    }
  });
}
