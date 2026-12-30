import type { PlayableSongBundle } from '../../model/bundle';
import { TierPrefs, playTier, unlockedTier } from '../../game/meta/tierPrefs';
import { bundleArrangements } from '../../game/tierEvents';

/** How long the song menu stays mounted to animate away (see index.css). */
export const MENU_EXIT_MS = 420;

export function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** The chart of `bundle` at the tier the player picked. */
export function arrangedSong(prefs: TierPrefs, bundle: PlayableSongBundle) {
  const id = bundle.song.id;
  // Most songs are on Standard: nothing to work out.
  if (Math.min(prefs.chosen[id] ?? 1, unlockedTier(prefs, id)) <= 1) return bundle.song;
  const { songs, available } = bundleArrangements(bundle);
  return songs[playTier(prefs, id, available)] ?? bundle.song;
}
