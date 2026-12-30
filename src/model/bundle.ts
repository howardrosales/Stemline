/** A song together with what the audio engine needs to play it. */
import type { StemId, HighwaySong } from './song';
import type { AnalysisJson } from './analysis';

export type AudioSourceData = ArrayBuffer | Blob;

export interface SynthEvent {
  stem: StemId;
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
  backingAudio?: AudioSourceData;
  /** The separator's analysis.json, kept so the track can be shared as it arrived. */
  analysis?: AnalysisJson;
}

export type PlayableSongBundle = DemoSongBundle | RealStemSongBundle;
