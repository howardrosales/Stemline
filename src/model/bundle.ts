/** A song together with what the audio engine needs to play it. */
import type { StemId, HighwaySong } from './song';
import type { AnalysisJson } from './analysis';

export type AudioSourceData = ArrayBuffer | Blob;

/**
 * Audio that plays behind the highway and is never charted: the vocals, and the
 * separator's residual of everything that is not one of the four playable parts
 * (its file in a bundle is `other.*`). Listed in the order they are mixed.
 */
export const BACKING_IDS = ['other', 'vocals'] as const;
export type BackingId = (typeof BACKING_IDS)[number];
export type BackingTracks<T = AudioSourceData> = Partial<Record<BackingId, T>>;

export interface SynthEvent {
  /** The part it belongs to, or 'backing' for accompaniment nobody plays. */
  stem: StemId | 'backing';
  time: number;
  duration: number;
  freq?: number; // pitched stems
  drumKind?: 'kick' | 'snare' | 'hat' | 'clap' | 'tom';
  gain: number;
}

export interface DemoSongBundle {
  song: HighwaySong;
  synthEvents: SynthEvent[];
}

export interface RealStemSongBundle {
  song: HighwaySong;
  audioBuffers: Partial<Record<StemId, AudioSourceData>>;
  backingTracks?: BackingTracks;
  /** The separator's analysis.json, kept so the track can be shared as it arrived. */
  analysis?: AnalysisJson;
}

export type PlayableSongBundle = DemoSongBundle | RealStemSongBundle;
