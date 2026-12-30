/** When a 3-2-1 countdown is needed before the highway moves. */
import { HighwaySong, NoteStatus, SPATIAL_STEM_ORDER, StemId } from '../types';
import { getLookaheadSec, projectTimeToDepth } from './projection';

export const COUNTDOWN_SECONDS = 3;

/**
 * Returns true when at least one unjudged (pending or holding) note on `activeStem`
 * is currently visible on the highway at `songTime`. Used for both start and resume
 * 3-second countdowns so empty gaps launch immediately without unnecessary waiting.
 */
export function hasVisibleNotesForCountdown(
  song: HighwaySong,
  activeStem: StemId,
  songTime: number,
  scrollSpeed: number,
  noteStatus?: Record<string, NoteStatus>,
  perspectiveRatio = 3.2,
  lookaheadScale = 1
): boolean {
  const notes = song.stems[activeStem];
  if (!notes || notes.length === 0) return false;
  const lookahead = getLookaheadSec(scrollSpeed) * Math.max(0.5, lookaheadScale);
  const depthOf = (time: number) => projectTimeToDepth(time, songTime, lookahead, perspectiveRatio);

  return notes.some((note) => {
    const status = noteStatus?.[note.id];
    if (status === 'hit' || status === 'missed') return false;

    const depth = depthOf(note.spotTime);
    if (depth > 0.005 && depth <= 1.25) return true;
    if (note.type !== 'hold' || note.length <= 0) return false;

    // A long tail can still be on the road after its head has gone by.
    const tailTime = note.spotTime + note.length;
    return (
      depthOf(tailTime) > 0.005 && tailTime >= songTime && note.spotTime <= songTime + lookahead
    );
  });
}

/**
 * Returns true when at least one note on the active starting stem is already visible
 * on the highway horizon at songTime = 0, meaning the player needs a 3s lead-in countdown.
 */
export function shouldStartWithCountdown(
  song: HighwaySong,
  activeStem: StemId,
  scrollSpeed: number,
  perspectiveRatio = 3.2,
  lookaheadScale = 1
): boolean {
  return hasVisibleNotesForCountdown(
    song,
    activeStem,
    0,
    scrollSpeed,
    undefined,
    perspectiveRatio,
    lookaheadScale
  );
}

/** Least time a note gets to travel before it reaches the line after a start countdown. */
export const START_RUNWAY_SEC = 1;

/**
 * The highway is held still during the start countdown. A chart that opens on (or
 * very near) 0:00 would freeze its first note on the judgment line, so the held
 * clock is set back just far enough to give that note a run-up once "1" clears.
 * Checks every stem, because the player can switch during the countdown.
 */
export function getStartLeadInSec(song: HighwaySong): number {
  let first = Infinity;
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const note of song.stems[stem]) first = Math.min(first, note.spotTime);
  }
  return first === Infinity ? 0 : Math.max(0, START_RUNWAY_SEC - Math.max(0, first));
}
