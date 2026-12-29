/**
 * Which venue is on screen, and how one hands over to the next.
 *
 * Only ONE venue is ever drawn. A haze rises over the backdrop, the venue is
 * swapped while nothing of it can be seen, and the haze clears on the new one.
 * Two skylines, two sets of particles or two weathers can never overlap, however
 * fast the player flicks between stems. The road, notes and judgement line are
 * painted after the haze, so they stay steady and readable throughout.
 *
 * Pure data (no canvas, no DOM) so it can be tested.
 */
import type { StemId } from '../types';
import type { SceneChapter, StemScene } from './sceneMood';

export const VENUE_COVER_SEC = 0.16;
export const VENUE_REVEAL_SEC = 0.34;

export interface VenueView {
  stem: StemId;
  /** This run's sky and weather; undefined until the song's scenes arrive. */
  scene?: StemScene;
  chapters: readonly SceneChapter[];
}

function sameVenue(a: VenueView, b: VenueView): boolean {
  return a.stem === b.stem && a.scene?.key === b.scene?.key;
}

export class VenueTransition {
  private view: VenueView | null = null;
  /** 0 = clear, 1 = fully hazed. */
  private level = 0;
  private covering = false;

  /**
   * Moves toward `target` and returns the one venue to draw this frame.
   * With `animate` false the change is immediate.
   */
  update(target: VenueView, dt: number, animate: boolean): VenueView {
    const current = this.view;
    // Nothing worth fading from: first frame, or the scenes had not arrived yet.
    if (!current || !current.scene || !animate) {
      this.view = target;
      this.level = 0;
      this.covering = false;
      return target;
    }

    if (sameVenue(current, target)) {
      // Includes switching back before the swap: just clear from where we are.
      this.view = target;
      this.covering = false;
      this.level = Math.max(0, this.level - dt / VENUE_REVEAL_SEC);
      return target;
    }

    this.covering = true;
    this.level = Math.min(1, this.level + dt / VENUE_COVER_SEC);
    if (this.level >= 1) {
      this.view = target;
      this.covering = false;
      return target;
    }
    return current;
  }

  /** Eased haze opacity, 0..1. */
  get veil(): number {
    const t = this.level;
    return t * t * (3 - 2 * t);
  }

  get busy(): boolean {
    return this.covering || this.level > 0;
  }
}
