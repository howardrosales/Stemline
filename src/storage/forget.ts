/**
 * Everything saved about one song, in one place. Anything new that is saved per
 * song must be removed here (forget.test.ts checks that nothing is left behind).
 */
import { evictTrack } from '../audio/engine/decodeCache';
import { deleteSongSpeed, deleteSongTier } from './preferences';
import { deleteBestMisses, deleteRecord } from './records';
import { deleteStoredTrack } from './tracks';

/**
 * The chart changed: the old bests belong to the old chart. What the player
 * unlocked or preferred stays.
 */
export function forgetBests(songId: string): void {
  deleteBestMisses(songId);
  deleteRecord(songId);
}

/**
 * The song was deleted: nothing of it stays. Everything but the stored track is
 * gone when this returns; the promise settles once that is too.
 */
export function forgetSong(songId: string): Promise<void> {
  forgetBests(songId);
  deleteSongTier(songId);
  deleteSongSpeed(songId);
  evictTrack(songId);
  // Non-fatal if browser storage refuses the deletion.
  return deleteStoredTrack(songId).catch(() => {});
}
