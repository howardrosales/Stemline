/** Shapes shared by the analysis-only chart engine. */
import type { ChartNote, SongSection, StemId } from '../../types';
import type { ChartConfig } from './config';

export interface RawDrumEvent {
  onset: number;
  class: number;
  velocity?: number;
}

export interface RawPitchedEvent {
  onset: number;
  offset: number;
  pitch: number;
  velocity?: number;
}

export interface AnalysisJson {
  version?: number;
  title?: string;
  duration: number;
  bpm: number;
  beats: number[];
  downbeats: number[];
  sections?: SongSection[];
  /** Per-beat normalized [0..1] stem RMS energy aligned with `beats`. */
  stemEnergy?: Partial<Record<StemId, number[]>>;
  events: {
    drums?: RawDrumEvent[];
    bass?: RawPitchedEvent[];
    guitar?: RawPitchedEvent[];
    piano?: RawPitchedEvent[];
    other?: RawPitchedEvent[];
  };
  stemsReady?: boolean;
  modelsRun?: string[];
  /** 'gm' once drum classes are General MIDI (see drumClasses.ts). */
  drumMap?: 'gm';
  /** A finished chart carried by songs from the shared library (checked before use). */
  chart?: unknown;
}

/** 0 = beat start (on-beat/downbeat), 2 = offbeat midpoint, 1 and 3 = outer 16ths. */
export type SubIndex = 0 | 1 | 2 | 3;

export interface SnapSpot {
  time: number;
  beatIndex: number;
  subIndex: SubIndex;
  beatDuration: number;
  isDownbeat: boolean;
}

export interface CandidateNote {
  id: string;
  stem: StemId;
  rawOnset: number;
  spotTime: number;
  beatIndex: number;
  beatDuration: number;
  subIndex: SubIndex;
  /** -1 = pickup region (before the first downbeat). */
  groupIndex: number;
  /** Quantized spot index inside the downbeat group (beatInBar * 4 + subIndex). */
  barSlot: number;
  /** Higher = stronger. */
  groupPosStrength: number;
  /** 0..1 normalized stem RMS energy on that beat (1.0 when unavailable). */
  beatEnergy: number;
  /** 0..1 groove-repeat consistency across matching bars. */
  repeatRhythmWeight: number;
  /** >0 when part of a contiguous melodic/rhythmic riff phrase. */
  riffScore: number;
  pitchOrClass: number;
  /** Drums default to 80, pitched notes without strength data to 0. */
  velocity: number;
  isDrum: boolean;
  type: ChartNote['type'];
  length: number;
  lane: number;
  rawOrder: number;
}

/** All simultaneous notes on one snapped spot: one rhythmic strike under the density caps. */
export interface OnsetCluster {
  spotTime: number;
  beatIndex: number;
  beatDuration: number;
  subIndex: SubIndex;
  groupIndex: number;
  barSlot: number;
  notes: CandidateNote[];
  representative: CandidateNote;
}

export interface PitchBounds {
  minPitch: number;
  maxPitch: number;
}

/** Song-wide facts every stem is charted against. */
export interface ChartContext {
  spots: SnapSpot[];
  /** The analysis beats as given (invalid values removed); `stemEnergy` is aligned to these. */
  rawBeats: readonly number[];
  downbeats: readonly number[];
  beatToGroupStart: ReadonlyMap<number, number>;
  sections: readonly SongSection[];
  pitchBounds: PitchBounds;
  duration: number;
  config: ChartConfig;
  /** The caller set `maxEventsPerBeat`: apply it as-is, without tempo-aware tightening. */
  explicitBeatCap: boolean;
  /** The caller set `maxEventsPerGroup`: apply it as-is, without tempo-aware tightening. */
  explicitGroupCap: boolean;
  fallbackBarSec: number;
}
