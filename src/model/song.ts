/** The chart of a song: the notes on the highway and the timing under them. */

export type StemId = 'drums' | 'bass' | 'guitar' | 'piano';

export type LaneCount = 4 | 5;

export type NoteType = 'tap' | 'hold';

/**
 * Exact charting-layer -> highway output contract from charting-rules.md:
 * spotTime (seconds), lane (0..4), type ('tap' | 'hold'), length (seconds, 0 for taps).
 * chordId groups simultaneous notes so a connecting bar renders and any member triggers all.
 */
export interface ChartNote {
  id: string;
  stem: StemId;
  spotTime: number;
  lane: number; // 0..4 (remapped cleanly when testing 4 lanes)
  type: NoteType;
  length: number; // 0 for tap, > 0 for hold (seconds)
  chordId?: string;
}

export interface SongSection {
  start: number;
  end: number;
  label:
    | 'intro'
    | 'verse'
    | 'pre-chorus'
    | 'chorus'
    | 'bridge'
    | 'inst'
    | 'silence'
    | 'outro';
  /** `start` moved onto a downbeat when one is within a beat (Kaggle script). */
  downbeatStart?: number;
}

export interface HighwaySong {
  id: string;
  title: string;
  bpm: number;
  duration: number; // seconds per seamless loop
  nativeLaneCount?: LaneCount;
  /** Set when the chart came from the audio-driven engines. */
  charterVersion?: number;
  /** Set on a harder arrangement of the chart (see tiers.ts). Missing = Standard. */
  tier?: 2 | 3;
  /** CHART_REVISION the notes were made with; missing on older charts. */
  chartRevision?: number;
  beats: number[];
  downbeats: number[];
  sections: SongSection[];
  stems: Record<StemId, ChartNote[]>;
  /** Where the music starts and ends inside the file (see songBounds.ts). */
  bounds?: {
    v: number;
    start: number;
    end: number;
    /** Edge stretches per stem where no note may sit (`game/edgeGate.ts`). */
    quiet?: Partial<Record<StemId, Array<[number, number]>>>;
  };
}
