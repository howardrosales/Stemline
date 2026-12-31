/**
 * Keeps a Standard drum chart within what two thumbs can do on a phone.
 *
 * Nothing is moved or re-laned. When a passage is too fast, whole strikes are
 * dropped, weakest first: the bar line, the beats, crashes and the backbeat are
 * the last to go, so a reduced fill still sounds like the fill. Charts that are
 * already inside the limits come through untouched.
 */

import { CALM_RUN } from './handRules';

export const DRUM_LIMITS = {
  /** Closest two strikes may come (s). */
  minGap: 0.11,
  /** Closest when the same thumb has to play both (s). */
  sameThumbGap: 0.14,
  /** Most strikes in any 1 s. */
  burst: 7,
  /** Most strikes per second over any 4 s. */
  sustained: 5.5,
  /** Strikes closer together than `fastSec` count as one run. */
  fastSec: 0.17,
  /** Longest such run. */
  maxRun: 5,
  /** Longest run one thumb plays by itself (a roll or double kick on one pad). */
  thumbRun: 3,
  /** Most strikes one thumb makes in any 1 s. */
  thumbBurst: 5,
} as const;

export interface DrumStrike {
  t: number;
  lanes: number[];
  /** Higher survives thinning. */
  weight: number;
  /** In a calm section: fast runs stay short (`handRules.ts`). */
  calm?: boolean;
}

export const LEFT_THUMB = 1;
export const RIGHT_THUMB = 2;

/**
 * The thumbs a strike needs. A chord takes both. Kick and snare are the left
 * thumb; hi-hat, tom and crash the right. That holds for 4 and 5 lanes alike:
 * the middle pad of five (hi-hat) counts as the right thumb, so a chart made
 * for five lanes is still playable when it is shown on four.
 */
export function drumThumbs(lanes: readonly number[]): number {
  if (lanes.length > 1) return LEFT_THUMB | RIGHT_THUMB;
  return lanes[0] < 2 ? LEFT_THUMB : RIGHT_THUMB;
}

/**
 * A long roll on one pad becomes steady 8ths, as a hand-made chart writes it.
 * Thinned strike by strike it would turn into an uneven gallop. A roll is more
 * strikes in a row on one pad than a thumb makes in a second, each coming
 * sooner than that thumb can keep up. Short bursts are left for the thinning.
 */
export function easeRolls<T extends DrumStrike & { sixteenth: boolean; tom?: boolean }>(strikes: readonly T[]): T[] {
  const { thumbBurst } = DRUM_LIMITS;
  const sorted = [...strikes].sort((a, b) => a.t - b.t);
  const dropped = new Set<T>();
  for (let from = 0, to = 1; to <= sorted.length; to++) {
    const prev = sorted[to - 1];
    const next = sorted[to];
    const rolls =
      next &&
      prev.lanes.length === 1 &&
      next.lanes.length === 1 &&
      // A roll down the toms is one hand's roll, though it changes lane.
      (next.lanes[0] === prev.lanes[0] || (prev.tom === true && next.tom === true)) &&
      next.t - prev.t < 1 / thumbBurst - 1e-6;
    if (rolls) continue;
    if (to - from > thumbBurst) {
      for (const s of sorted.slice(from, to)) if (s.sixteenth) dropped.add(s);
    }
    from = to;
  }
  return strikes.filter((s) => !dropped.has(s));
}

export function thinDrumStrikes<T extends DrumStrike>(strikes: readonly T[]): T[] {
  const { minGap, sameThumbGap, burst, sustained, fastSec, maxRun, thumbRun, thumbBurst } = DRUM_LIMITS;
  const sharesThumb = (a: T, b: T) => (drumThumbs(a.lanes) & drumThumbs(b.lanes)) !== 0;
  /** Accepted strikes, in time order. */
  const kept: T[] = [];

  /** Does any `width` second window holding `kept[at]` count more than `limit` of `list`? */
  const tooMany = (list: readonly T[], at: number, width: number, limit: number): boolean => {
    for (let a = at; a >= 0 && list[at].t - list[a].t < width; a--) {
      let b = at;
      while (b + 1 < list.length && list[b + 1].t - list[a].t < width) b++;
      if (b - a + 1 > limit) return true;
    }
    return false;
  };

  /** Strikes in a row through `at`, each closer than `fastSec` to the last and passing `joins`. */
  const runLength = (at: number, joins: (s: T) => boolean): number => {
    let run = 1;
    for (let i = at; i > 0 && kept[i].t - kept[i - 1].t < fastSec && joins(kept[i - 1]); i--) run++;
    for (let i = at; i + 1 < kept.length && kept[i + 1].t - kept[i].t < fastSec && joins(kept[i + 1]); i++) run++;
    return run;
  };

  const fits = (at: number): boolean => {
    const s = kept[at];
    for (const n of [kept[at - 1], kept[at + 1]]) {
      if (!n) continue;
      const gap = Math.abs(n.t - s.t);
      if (gap < (sharesThumb(n, s) ? sameThumbGap : minGap) - 1e-6) return false;
    }
    if (runLength(at, () => true) > (s.calm ? CALM_RUN : maxRun)) return false;
    if (tooMany(kept, at, 1, burst) || tooMany(kept, at, 4, Math.floor(sustained * 4))) return false;
    for (const thumb of [LEFT_THUMB, RIGHT_THUMB]) {
      const uses = (n: T) => (drumThumbs(n.lanes) & thumb) !== 0;
      if (!uses(s)) continue;
      if (runLength(at, uses) > thumbRun) return false;
      const own = kept.filter(uses);
      if (tooMany(own, own.indexOf(s), 1, thumbBurst)) return false;
    }
    return true;
  };

  for (const s of [...strikes].sort((a, b) => b.weight - a.weight || a.t - b.t)) {
    let at = 0;
    let hi = kept.length;
    while (at < hi) {
      const mid = (at + hi) >>> 1;
      if (kept[mid].t < s.t) at = mid + 1;
      else hi = mid;
    }
    kept.splice(at, 0, s);
    if (!fits(at)) kept.splice(at, 1);
  }
  return kept;
}
