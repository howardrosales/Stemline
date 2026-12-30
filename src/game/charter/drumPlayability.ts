/**
 * Keeps a Standard drum chart within what two thumbs can do on a phone.
 *
 * Nothing is moved or re-laned. When a passage is too fast, whole strikes are
 * dropped, weakest first: the bar line, the beats, crashes and the backbeat are
 * the last to go, so a reduced fill still sounds like the fill. Charts that are
 * already inside the limits come through untouched.
 */
import { getEffectiveLane } from '../engine/lanes';
import type { LaneCount } from '../types';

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
} as const;

export interface DrumStrike {
  t: number;
  lanes: number[];
  /** Higher survives thinning. */
  weight: number;
}

export function thinDrumStrikes<T extends DrumStrike>(strikes: readonly T[], laneCount: LaneCount): T[] {
  const { minGap, sameThumbGap, burst, sustained, fastSec, maxRun } = DRUM_LIMITS;
  /** 0 = left thumb, 1 = right, -1 = both, null = whichever is free (middle of five). */
  const thumbs = (s: T) => {
    if (s.lanes.length > 1) return -1;
    if (laneCount === 5 && s.lanes[0] === 2) return null;
    return getEffectiveLane(s.lanes[0], 4, laneCount) < 2 ? 0 : 1;
  };
  const oneThumb = (a: T, b: T): boolean => {
    const x = thumbs(a);
    const y = thumbs(b);
    if (x === -1 || y === -1) return true;
    // The same pad twice in a row is one thumb, wherever the pad is.
    return a.lanes[0] === b.lanes[0] || (x !== null && x === y);
  };
  /** Accepted strikes, in time order. */
  const kept: T[] = [];

  const tooMany = (at: number, width: number, limit: number): boolean => {
    // Every window of `width` seconds that starts on a strike and holds the new one.
    for (let a = at; a >= 0 && kept[at].t - kept[a].t < width; a--) {
      let b = at;
      while (b + 1 < kept.length && kept[b + 1].t - kept[a].t < width) b++;
      if (b - a + 1 > limit) return true;
    }
    return false;
  };

  const fits = (at: number): boolean => {
    const s = kept[at];
    for (const n of [kept[at - 1], kept[at + 1]]) {
      if (!n) continue;
      const gap = Math.abs(n.t - s.t);
      if (gap < (oneThumb(n, s) ? sameThumbGap : minGap) - 1e-6) return false;
    }
    let run = 1;
    for (let i = at; i > 0 && kept[i].t - kept[i - 1].t < fastSec; i--) run++;
    for (let i = at; i + 1 < kept.length && kept[i + 1].t - kept[i].t < fastSec; i++) run++;
    if (run > maxRun) return false;
    return !tooMany(at, 1, burst) && !tooMany(at, 4, Math.floor(sustained * 4));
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
