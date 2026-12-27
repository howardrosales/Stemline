export type StemId = 'drums' | 'bass' | 'guitar' | 'piano' | 'other';

export const SPATIAL_STEM_ORDER: readonly StemId[] = [
  'drums',
  'bass',
  'guitar',
  'piano',
  'other',
] as const;

export const STEM_LABELS: Record<StemId, string> = {
  drums: 'Drums',
  bass: 'Bass',
  guitar: 'Guitar',
  piano: 'Piano',
  other: 'Other',
};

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
}

export interface HighwaySong {
  id: string;
  title: string;
  bpm: number;
  duration: number; // seconds per seamless loop
  nativeLaneCount?: LaneCount;
  beats: number[];
  downbeats: number[];
  sections: SongSection[];
  stems: Record<StemId, ChartNote[]>;
}

export type NoteStatus = 'pending' | 'holding' | 'hit' | 'missed';

export interface ActiveHold {
  noteId: string;
  chordId?: string;
  endTime: number;
  triggerLane: number;
}

export interface StemRuntimeState {
  ducked: boolean;
  noteStatus: Record<string, NoteStatus>;
  activeHolds: ActiveHold[];
}

export type GamePhase = 'title' | 'playing' | 'paused' | 'ended';

export interface NoteStatusDelta {
  id: string;
  status: NoteStatus;
}

export interface EngineFeedbackEvent {
  type: 'hit' | 'hold_start' | 'hold_complete' | 'miss' | 'hold_fail' | 'empty_tap' | 'switch';
  stem: StemId;
  lanes: number[];
  songTime: number;
  chord: boolean;
  /** Signed offset in seconds (songTime - spotTime): negative = early, positive = late. */
  timingDelta?: number;
  /** Exact notes whose status changed on this event for O(1) renderer delta sync. */
  changedNotes?: NoteStatusDelta[];
}

export interface EngineState {
  song: HighwaySong;
  laneCount: LaneCount;
  scrollSpeed: number; // multiplier: 0.6..2.2 (higher = faster approach)
  phase: GamePhase;
  activeStem: StemId;
  availableStems: StemId[];
  pressedLanes: boolean[];
  stems: Record<StemId, StemRuntimeState>;
  songTime: number;
  muted: boolean;
  loopCount: number;
}

export const LANE_COLORS: readonly string[] = [
  '#E05A47', // 0: Warm Vermilion
  '#E5A93C', // 1: Amber Gold
  '#38B2AC', // 2: Sage Teal
  '#5B8DEF', // 3: Cobalt Slate
  '#E6E1D6', // 4: Warm Ivory
] as const;

export const LANE_KEYS_5: readonly string[] = ['D', 'F', 'SPC', 'J', 'K'] as const;
export const LANE_KEYS_4: readonly string[] = ['D', 'F', 'J', 'K'] as const;

export const HIT_WINDOW_EARLY = 0.101; // seconds before spotTime (75% of 0.135s)
export const HIT_WINDOW_LATE = 0.101; // seconds after spotTime (75% of 0.135s)
export const HOLD_TAIL_GRACE = 0.071; // seconds forgiveness right before tail ends (75% of 0.095s)
export const BASE_LOOKAHEAD_SEC = 1.9; // at scrollSpeed = 1.0
