import type { PlayableSongBundle } from '../../audio/stemSynth';
import { RecordsMap, songRatings } from '../../audio/runRecords';
import { playerRating } from '../../game/meta/grade';
import type { DrillSpot } from '../../game/meta/practice';
import { EngineState, SPATIAL_STEM_ORDER } from '../../game/types';
import type { DrillView } from '../PracticeHud';

/** How long the song menu stays mounted to animate away (see index.css). */
export const MENU_EXIT_MS = 420;
/** How long the last of the audio takes to fade when only silence would follow. */
export const END_FADE_SEC = 1.8;
export const SCENE_TAKE_KEY = 'stemline-scene-take';

/**
 * The next scene not yet played. Each run is dealt a different sky (see
 * sceneMood.ts), and the menu preview shows it BEFORE the run does.
 */
export function readSceneTake(): number {
  try {
    return Number(window.localStorage.getItem(SCENE_TAKE_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** The running practice drill. `view` is the part React draws. */
export interface Drill extends DrillSpot {
  full: PlayableSongBundle;
  /** The whole chart at the tier played, and the slice of it that loops. */
  chart: EngineState['song'];
  song: EngineState['song'];
  hits: number;
  misses: number;
  strays: number;
  view: DrillView;
}

export const ratingOf = (records: RecordsMap) => playerRating(songRatings(records));

export function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function setlistSongs(bundles: readonly PlayableSongBundle[]) {
  return bundles.map((b) => ({
    id: b.song.id,
    title: b.song.title,
    stemCount: SPATIAL_STEM_ORDER.filter((s) => b.song.stems[s].length > 0).length,
  }));
}
