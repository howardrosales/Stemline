/**
 * The rules engine's public surface. The implementation lives in ./engine/;
 * everything outside that folder keeps importing from here.
 */
export { getAvailableStems, getSpawnStem, getEffectiveLane } from './engine/lanes';
export {
  getChordMembers,
  countIndependentGroupsAtTime,
  enforceMobileGroupLimit,
} from './engine/chords';
export { tailGraceSec, sustainHeldSec } from './engine/sustain';
export { getLookaheadSec, projectTimeToDepth } from './engine/projection';
export {
  COUNTDOWN_SECONDS,
  START_RUNWAY_SEC,
  hasVisibleNotesForCountdown,
  shouldStartWithCountdown,
  getStartLeadInSec,
} from './engine/countdown';
export { createInitialState, resetSongRuntime, setLaneCount, setScrollSpeed } from './engine/state';
export { advancePlayback } from './engine/playback';
export { handleLanePress } from './engine/press';
export { handleLaneRelease, clearAllPressedLanes, setLanePressed } from './engine/release';
export { switchStem } from './engine/switching';
export { finalizeSongEnd, computeSongSummary } from './engine/summary';
export type { StemMissSummary, SongSummary } from './engine/summary';
