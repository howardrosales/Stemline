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
  bounds?: { v: number; start: number; end: number };
}

export type NoteStatus = 'pending' | 'holding' | 'hit' | 'missed';

export interface ActiveHold {
  noteId: string;
  chordId?: string;
  endTime: number;
  triggerLane: number;
  /** Charted sustain length in seconds. */
  lengthSec: number;
  /** Every lane of the chord this sustain was struck with. */
  lanes: number[];
  /** No finger is on it (pause, lost focus): it must be pressed again. */
  lifted?: boolean;
  /** Song time by which a lifted sustain has to be pressed again. */
  regrabUntil?: number;
  /** Seconds of the tail already carried when the finger came off. */
  liftedSec?: number;
}

/** How far along one sustain was, for paying its points. */
export interface SustainProgress {
  noteId: string;
  heldSec: number;
}

export interface StemRuntimeState {
  /** The part is cut out of the mix until the next hit. Only the active stem can be ducked. */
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
  /** Set on an 'empty_tap' that counts as a bad strum: clank and cut the part. */
  overstrum?: boolean;
  /** Charted time of the target that was hit or missed. */
  noteTime?: number;
  /** Charted sustain length on 'hold_complete' / 'hold_fail'. */
  holdSec?: number;
  /** Per-note amount carried on 'hold_complete' / 'hold_fail'. */
  sustains?: SustainProgress[];
  /** A 'miss' that went by before the player could react to a stem switch: no penalty. */
  stale?: boolean;
  /** A 'hold_fail' caused by leaving the stem rather than letting go. */
  bySwitch?: boolean;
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
  /** Song time of the last stem switch; notes that expired before it cannot cut the audio. */
  activeSince?: number;
  /** Player's timing calibration (s). Positive = their taps arrive late. Judging only. */
  inputOffsetSec?: number;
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
/**
 * When two notes in a lane are both inside the window, the older one is hit,
 * unless it is already later than STALE_LATE and the newer one is dead on
 * (within DEAD_ON). Keeps a late run of fast notes from skipping ahead.
 */
export const STALE_LATE_SEC = 0.065;
export const DEAD_ON_SEC = 0.035;
export const HOLD_TAIL_GRACE = 0.12; // lifting this close to the tail end counts as carried
/** Time to get a finger back on a sustain after a pause. */
export const HOLD_REGRAB_SEC = 0.6;
/** After a stem switch, notes this close cannot be penalised (they can still be hit). */
export const SWITCH_GRACE_SEC = 0.25;
export const BASE_LOOKAHEAD_SEC = 1.9; // at scrollSpeed = 1.0
