/**
 * The physical ceiling of a Standard drum chart.
 *
 * How hard a drum chart is comes from the song: a hand-made chart writes what
 * the drummer plays. So these limits are not a difficulty setting. They only
 * catch what no player can strike, or what a transcription wrote twice.
 * (Same approach as `GUITAR_LIMITS`.)
 *
 * Nothing is moved or re-laned. When a passage is past the ceiling, whole
 * strikes are dropped, weakest first: the bar line, the beats, crashes and the
 * backbeat are the last to go. Charts inside the limits come through untouched.
 */

export const DRUM_LIMITS = {
  /** Closest two strikes may come, one for each thumb (s). */
  minGap: 0.065,
  /** Closest when the same thumb has to play both (s): 16ths up to about 175 BPM. */
  sameThumbGap: 0.085,
  /** Most strikes in any 1 s. */
  burst: 13,
  /** Most strikes per second over any 4 s. */
  sustained: 11,
  /** Most strikes one thumb makes in any 1 s. */
  thumbBurst: 11,
  /** A tom hit with another strike this close is part of a fill (`drumHands.ts`). */
  fastSec: 0.17,
  /** Strikes on one pad closer than this are a roll (s): 16ths above about 157 BPM. */
  rollSec: 0.095,
  /** Longest roll kept as written; a longer one becomes steady 8ths. */
  rollRun: 4,
} as const;

/**
 * The one-thumb spacing of charts made before `DRUM_FEEL_REVISION` (s). Their
 * harder tiers keep it, so those arrangements and their bests do not change.
 */
export const LEGACY_SAME_THUMB_GAP = 0.14;

export interface DrumStrike {
  t: number;
  lanes: number[];
  /** Higher survives thinning. */
  weight: number;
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
 * A long roll too fast to tap on one pad becomes steady 8ths, as a hand-made
 * chart writes it. Thinned strike by strike it would turn into an uneven
 * gallop. Slower rolls, and short bursts, are charted as played.
 */
export function easeRolls<T extends DrumStrike & { sixteenth: boolean; tom?: boolean }>(strikes: readonly T[]): T[] {
  const { rollSec, rollRun } = DRUM_LIMITS;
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
      next.t - prev.t < rollSec - 1e-6;
    if (rolls) continue;
    if (to - from > rollRun) {
      for (const s of sorted.slice(from, to)) if (s.sixteenth) dropped.add(s);
    }
    from = to;
  }
  return strikes.filter((s) => !dropped.has(s));
}

export function thinDrumStrikes<T extends DrumStrike>(strikes: readonly T[]): T[] {
  const { minGap, sameThumbGap, burst, sustained, thumbBurst } = DRUM_LIMITS;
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

  const fits = (at: number): boolean => {
    const s = kept[at];
    for (const n of [kept[at - 1], kept[at + 1]]) {
      if (!n) continue;
      const gap = Math.abs(n.t - s.t);
      if (gap < (sharesThumb(n, s) ? sameThumbGap : minGap) - 1e-6) return false;
    }
    if (tooMany(kept, at, 1, burst) || tooMany(kept, at, 4, Math.floor(sustained * 4))) return false;
    for (const thumb of [LEFT_THUMB, RIGHT_THUMB]) {
      const uses = (n: T) => (drumThumbs(n.lanes) & thumb) !== 0;
      if (!uses(s)) continue;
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
