/** What is remembered about a song between runs. */
import type { StemId } from './song';

export type Grade = 'D' | 'C' | 'B' | 'A' | 'S' | 'SS';

export type Lamp = 'none' | 'clear' | 'fc' | 'ap';

/** A weak spot as kept with a song record. `start`/`end` are the section's. */
export interface SavedSpot {
  stem: StemId;
  start: number;
  end: number;
  missed: number;
  total: number;
  /** Cleared in a drill since the run that found it. */
  drilled?: boolean;
}

/** The latest completed run, trimmed to what the song menu can show. */
export interface LastRun {
  at: number;
  score: number;
  accuracy: number;
  bestStreak: number;
  maxLayers: number;
  missed: number;
  overstrums: number;
  pocket: number;
  tight: number;
  early: number;
  late: number;
  avgOffsetMs: number | null;
  style: string;
  stems: Array<{ stem: StemId; accuracy: number | null; notesHit: number; chartNotes: number }>;
}

export interface SongRecord {
  /** Note counts per stem; a re-charted song starts a fresh record. */
  chart: string;
  plays: number;
  bestScore: number;
  bestAccuracy: number;
  bestStreak: number;
  bestLayers: number;
  pace: number[];
  mastered: StemId[];
  stemAccuracy: Partial<Record<StemId, number>>;
  recent: number[];
  /** Every feat earned on this chart. Missing on records saved before feats were kept. */
  feats?: string[];
  last?: LastRun;
  /** Best grade, lamp and rating. Missing until a run is finished after grades arrived. */
  grade?: Grade;
  lamp?: Lamp;
  rating?: number;
  /**
   * Where finished runs struggled, for drilling later. Missing on records saved
   * before spots were kept; empty when nothing is weak.
   */
  weak?: SavedSpot[];
}
