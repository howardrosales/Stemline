/** The separator's analysis.json. */
import type { StemId, SongSection } from './song';

export interface RawDrumEvent {
  onset: number;
  class: number;
  velocity?: number;
  /** 2 = two transcription models found it, 1 = one only (or no second model ran). */
  agree?: number;
}

export interface RawPitchedEvent {
  onset: number;
  offset: number;
  pitch: number;
  velocity?: number;
  agree?: number;
}

export interface AnalysisJson {
  version?: number;
  title?: string;
  duration: number;
  bpm: number;
  beats: number[];
  downbeats: number[];
  sections?: SongSection[];
  /** SongFormer's `silence` spans (from `sectionsByModel`), kept for the start and end. */
  heardSilence?: SongSection[];
  /** Per-beat normalized [0..1] stem RMS energy aligned with `beats`. */
  stemEnergy?: Partial<Record<StemId, number[]>>;
  events: {
    drums?: RawDrumEvent[];
    bass?: RawPitchedEvent[];
    guitar?: RawPitchedEvent[];
    piano?: RawPitchedEvent[];
  };
  /** Notes only the second transcriber heard, left out of `events`. Kept for bass and guitar (a witness). */
  candidates?: { bass?: RawPitchedEvent[]; guitar?: RawPitchedEvent[] };
  /** Which model transcribed each stem; 'skipped-silent' when the part is absent. A failed stem has no entry. */
  engines?: Partial<Record<StemId, string>>;
  stemsReady?: boolean;
  modelsRun?: string[];
  /** 'gm' once drum classes are General MIDI (see drumClasses.ts). */
  drumMap?: 'gm';
  /** A finished chart carried by songs from the shared library (checked before use). */
  chart?: unknown;
}
