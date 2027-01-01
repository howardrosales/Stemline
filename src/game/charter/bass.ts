/**
 * Bass charting rules: what a hand charter does that the shared pitched
 * pipeline does not.
 *
 *   - one note at a time: the transcription is cleaned before it is believed;
 *   - dynamics: ghost notes are left out, accents outlast their neighbours;
 *   - speed limits (bass keeps every played note, see `BASS_CHART_LIMITS`),
 *     thinned the same way every time a bar repeats;
 *   - "hand positions" (`bassPositions.ts` for bass; `bassLanes` here serves
 *     guitar and piano single notes).
 */
import type { PatternBars, SourceEvent } from './common';
import { CALM_RUN } from './handRules';
import type { Slot } from './pitched';

/** Standard bass: the same ceilings a thumb gets on Standard drums. */
export const BASS_LIMITS = {
  /** Closest two notes may come (s). */
  minGap: 0.11,
  /** Most notes in any 1 s. */
  burst: 7,
  /** Most notes per second over any 4 s: straight 8ths at 170 BPM still fit. */
  sustained: 5.75,
  /** Notes closer together than this form a run (s). */
  fastGap: 0.17,
  /** Longest run: a beat of 16ths and the note it lands on. */
  maxRun: 5,
  /** Longest fast run on one note: it stays on one lane, so one thumb plays it all. */
  maxRepeat: 2,
  /** One note repeated closer than this counts towards `maxRepeat` (s). */
  jackGap: 0.17,
  /** Longest run in a calm section (`handRules.ts`). */
  calmRun: CALM_RUN,
} as const;

export type SpeedLimits = { [K in keyof typeof BASS_LIMITS]: number };

/**
 * Standard bass charts what is played, as a hand-made expert chart does: the
 * difficulty is the song's. A gallop stays a gallop and a run keeps every note.
 * Doubtful notes are still removed, but on evidence (ghost velocity, second
 * opinion, no ring), never because the line is fast. What is left here only
 * stops a double detection: under a swung 16th at 160 BPM.
 *
 * `BASS_LIMITS` above stays as it was for piano, the harder tiers and older charts.
 */
export const BASS_CHART_LIMITS: SpeedLimits = {
  minGap: 0.06,
  burst: 16,
  sustained: 14,
  fastGap: 0.17,
  maxRun: Infinity,
  maxRepeat: Infinity,
  jackGap: 0.17,
  calmRun: Infinity,
};

/**
 * Standard guitar follows the song: how busy it is sets how hard it plays, and
 * only what two thumbs cannot physically do is thinned.
 *   - 16ths up to about 175 BPM, 10 notes a second over four seconds;
 *   - no cap on the length of a run: a stream the song keeps up is kept up;
 *   - one thumb repeating one note: up to 4 in a row when closer than 130 ms,
 *     so gallops, 8th chugs and slower tremolos are whole;
 *   - calm sections are not thinned: a calm passage is already calm.
 */
export const GUITAR_LIMITS: SpeedLimits = {
  minGap: 0.085,
  burst: 11,
  sustained: 10,
  fastGap: 0.17,
  maxRun: Infinity,
  maxRepeat: 4,
  jackGap: 0.13,
  calmRun: Infinity,
};

const SAME_ONSET_SEC = 0.045;

/**
 * A bass line sounds one note at a time. Where the transcription reports
 * several at once, the extras are overtones or ghosts: the loudest is kept, the
 * lower one on a tie (the fundamental).
 *
 * With `trustAgreement`, a note both transcription models heard (same pitch,
 * `agree: 2`) is kept over a louder one that only one model heard.
 */
export function cleanBassEvents(events: readonly SourceEvent[], trustAgreement = false): SourceEvent[] {
  const both = (e: SourceEvent) => (trustAgreement && (e.agree ?? 0) >= 2 ? 1 : 0);
  const sorted = events
    .filter((e) => Number.isFinite(e.onset))
    .sort((a, b) => a.onset - b.onset || (a.pitch ?? 0) - (b.pitch ?? 0));
  const out: SourceEvent[] = [];
  let first = -Infinity;
  for (const e of sorted) {
    if (e.onset - first > SAME_ONSET_SEC) {
      first = e.onset;
      out.push(e);
      continue;
    }
    const kept = out[out.length - 1];
    const louder = (e.velocity ?? 80) - (kept.velocity ?? 80);
    const surer = both(e) - both(kept);
    const wins = surer ? surer > 0 : louder > 0 || (louder === 0 && (e.pitch ?? 0) < (kept.pitch ?? 0));
    if (wins) out[out.length - 1] = e;
  }
  return out;
}

/**
 * Drops an octave or twelfth reported over a note that is still sounding: an
 * overtone, not a second pluck. For cleaned events, in onset order.
 */
export function dropBassOvertones(events: readonly SourceEvent[]): SourceEvent[] {
  let under: SourceEvent | undefined;
  return events.filter((e) => {
    const step = (e.pitch ?? 0) - (under?.pitch ?? 0);
    if (under && [12, 19, 24].includes(step) && (under.offset ?? under.onset) > e.onset + 0.05) return false;
    under = e;
    return true;
  });
}

/* --------------------------------- dynamics -------------------------------- */

/** A note under this share of the loud notes around it is a ghost. */
const GHOST_SHARE = 0.45;
/** A note this far over them is an accent. */
const ACCENT_SHARE = 1.2;
/** How far before and after a note its loudness is judged (s). */
const DYNAMICS_SEC = 3;

/**
 * Ghost notes and accents, from the transcribed velocity. A note must be quiet
 * (or loud) against what comes just before AND just after it, so a change of
 * section level marks nothing. Equal velocities (no loudness
 * information) mark nothing.
 */
export function bassDynamics(events: readonly SourceEvent[]): Map<SourceEvent, 'ghost' | 'accent'> {
  const out = new Map<SourceEvent, 'ghost' | 'accent'>();
  const sorted = [...events].sort((a, b) => a.onset - b.onset);
  const loud = (from: number, to: number): number | null => {
    const v = sorted.slice(from, to).flatMap((e) => (e.velocity === undefined ? [] : [e.velocity]));
    if (v.length < 2) return null;
    v.sort((a, b) => a - b);
    return v[Math.floor((v.length - 1) * 0.75)];
  };
  let lo = 0;
  let hi = 0;
  sorted.forEach((e, k) => {
    while (sorted[lo].onset < e.onset - DYNAMICS_SEC) lo++;
    while (hi < sorted.length && sorted[hi].onset <= e.onset + DYNAMICS_SEC) hi++;
    const sides = [loud(lo, k), loud(k + 1, hi)].filter((v): v is number => v !== null);
    if (e.velocity === undefined || !sides.length) return;
    if (e.velocity < Math.min(...sides) * GHOST_SHARE) out.set(e, 'ghost');
    else if (e.velocity >= Math.max(...sides) * ACCENT_SHARE) out.set(e, 'accent');
  });
  return out;
}

/**
 * A hand charter leaves ghost notes off the off-16ths (they are felt more than
 * heard) and keeps the accents when a fast line has to be thinned.
 */
export function applyBassDynamics(slots: Slot[], events: readonly SourceEvent[]): void {
  const marks = bassDynamics(events);
  if (!marks.size) return;
  for (const s of slots) {
    let near: SourceEvent | undefined;
    for (const e of events) {
      const off = Math.abs(e.onset - s.t);
      if (off <= 0.05 && (!near || off < Math.abs(near.onset - s.t))) near = e;
    }
    const mark = near && marks.get(near);
    if (mark === 'accent') s.accent = true;
    // All three flags, so a repeated bar cannot vote it back in.
    else if (mark === 'ghost' && s.i % 2 === 1) s.on = s.heard = s.backed = false;
  }
}

/* ------------------------------- speed limits ------------------------------ */

interface Timed {
  t: number;
  root: number;
  /** In a calm section: fast runs stay short. */
  calm?: boolean;
}

/** Can `add` join the sorted, already playable `kept`? */
function playable(kept: readonly Timed[], add: Timed, limits: SpeedLimits): boolean {
  const { minGap, burst, sustained, fastGap, maxRepeat, jackGap, calmRun } = limits;
  const maxRun = add.calm ? Math.min(calmRun, limits.maxRun) : limits.maxRun;
  let at = 0;
  while (at < kept.length && kept[at].t < add.t) at++;
  const prev = kept[at - 1];
  const next = kept[at];
  if ((prev && add.t - prev.t < minGap) || (next && next.t - add.t < minGap)) return false;

  const all = [...kept.slice(0, at), add, ...kept.slice(at)];
  for (const [width, max] of [
    [1, burst],
    [4, Math.floor(sustained * 4)],
  ]) {
    // Every window of this width that contains the new note.
    for (let i = at; i >= 0 && add.t - all[i].t < width - 1e-4; i--) {
      if (i + max < all.length && all[i + max].t - all[i].t < width - 1e-4) return false;
    }
  }

  let lo = at;
  while (lo > 0 && all[lo].t - all[lo - 1].t < fastGap) lo--;
  let hi = at;
  while (hi + 1 < all.length && all[hi + 1].t - all[hi].t < fastGap) hi++;
  if (hi - lo + 1 > maxRun) return false;
  let same = 1;
  for (let i = lo + 1; i <= hi; i++) {
    same = all[i].root === all[i - 1].root && all[i].t - all[i - 1].t < jackGap ? same + 1 : 1;
    if (same > maxRepeat) return false;
  }
  return true;
}

function insert(list: Timed[], item: Timed): void {
  let at = list.length;
  while (at > 0 && list[at - 1].t > item.t) at--;
  list.splice(at, 0, item);
}

/** The pulse stays first: bar line, beats, 8ths, then 16ths; a new note or an accent beats a repeat. */
function weight(inBar: number, changed: boolean, accent?: boolean, confirmed?: boolean): number {
  const metric = inBar === 0 ? 8 : inBar % 4 === 0 ? 6 : inBar % 2 === 0 ? 4 : 2;
  // All bonuses together stay under one metric step: a beat still outlasts an off-beat.
  return metric + (changed ? 1 : 0) + (accent ? 0.7 : 0) + (confirmed ? 0.2 : 0);
}

/**
 * Switches off the notes two thumbs cannot fairly play (bass, and guitar). Each distinct bar is
 * thinned once, as if it looped, so a repeated riff always loses the same
 * notes; a last pass covers the joins between different bars.
 */
export function limitSpeed(
  slots: Slot[],
  phase: number,
  patterns?: PatternBars,
  limits: SpeedLimits = BASS_LIMITS,
  /** Seconds per beat of each passage (`localPeriods`): a tempo change needs its own thinning. */
  tempo: readonly number[] = [],
): void {
  const length = patterns?.length ?? 16;
  const starts = patterns?.starts ?? [];
  if (!patterns) for (let s = phase * 4; s + length <= slots.length; s += length) starts.push(s);

  const changed = new Set<Slot>();
  let last = -2;
  for (const s of slots) {
    if (!s.on) continue;
    if (s.root !== last) changed.add(s);
    last = s.root;
  }

  const decided = new Map<string, Set<number>>();
  for (const start of starts) {
    const bar = slots.slice(start, start + length);
    const on = bar.flatMap((s, k) => (s.on ? [k] : []));
    if (!on.length || bar.length < length) continue;
    // The same riff in a verse and in a chorus has its own limits, so its own cuts.
    const key = `${tempo[start >> 2] ?? ''}|${on.map((k) => `${k}:${bar[k].root}${bar[k].calm ? 'c' : ''}`).join(' ')}`;
    let keep = decided.get(key);
    if (!keep) {
      keep = new Set<number>();
      const span = bar[length - 1].t - bar[0].t + (bar[length - 1].t - bar[length - 2].t);
      // Enough copies either side to fill the longest window.
      const reps = Math.ceil(4 / span);
      const loop: Timed[] = [];
      const rank = (k: number) => weight(k, changed.has(bar[k]), bar[k].accent, bar[k].confirmed);
      const order = [...on].sort((a, b) => rank(b) - rank(a) || a - b);
      for (const k of order) {
        const trial = [...loop];
        let fits = true;
        for (let r = -reps; fits && r <= reps; r++) {
          const note = { t: bar[k].t - bar[0].t + r * span, root: bar[k].root, calm: bar[k].calm };
          fits = playable(trial, note, limits);
          if (fits) insert(trial, note);
        }
        if (!fits) continue;
        loop.splice(0, loop.length, ...trial);
        keep.add(k);
      }
      decided.set(key, keep);
    }
    for (const k of on) if (!keep.has(k)) bar[k].on = false;
  }

  const kept: Timed[] = [];
  const rest = slots
    .map((s, i) => ({ s, w: weight((i - (starts[0] ?? 0) + length * 4) % length, changed.has(s), s.accent, s.confirmed) }))
    .filter(({ s }) => s.on)
    .sort((a, b) => b.w - a.w || a.s.t - b.s.t);
  for (const { s } of rest) {
    if (playable(kept, s, limits)) insert(kept, { t: s.t, root: s.root, calm: s.calm });
    else s.on = false;
  }
}

/* ------------------------------ hand positions ----------------------------- */

/** Every way to put `k` notes on `lanes` lanes, low to high. */
function positions(k: number, lanes: number, from = 0): number[][] {
  if (!k) return [[]];
  const out: number[][] = [];
  for (let l = from; l <= lanes - k; l++) {
    for (const tail of positions(k - 1, lanes, l + 1)) out.push([l, ...tail]);
  }
  return out;
}

/** Furthest apart (semitones) two notes may be and still share a lane. */
const SHARE_SEMITONES = 2;
const MAX_SHARED = 2;

/**
 * One group per lane for a bar that has a note or two more than there are
 * lanes: the closest pitches share, preferring a pair rarely played back to
 * back. Null when that would not do, and the bar is split instead.
 */
function shareLanes(
  hits: readonly Slot[],
  pitches: readonly number[],
  laneCount: number,
  limits: SpeedLimits,
  /** Never let two notes of a fast run share a lane: split the bar instead. */
  noFlat = false,
): number[][] | null {
  const groups = [...new Set(pitches)].sort((a, b) => a - b).map((p) => [p]);
  if (groups.length - laneCount > MAX_SHARED) return null;
  while (groups.length > laneCount) {
    let best = -1;
    let bestCost = Infinity;
    for (let g = 0; g + 1 < groups.length; g++) {
      const merged = [...groups[g], ...groups[g + 1]];
      const span = merged[merged.length - 1] - merged[0];
      if (merged[0] < 0 || span > SHARE_SEMITONES) continue;
      let turns = 0;
      let flat = false;
      let run = 1;
      let longest = 1;
      for (let k = 1; k < pitches.length; k++) {
        const together = merged.includes(pitches[k]) && merged.includes(pitches[k - 1]);
        if (together && pitches[k] !== pitches[k - 1]) {
          turns++;
          flat ||= noFlat && hits[k].t - hits[k - 1].t < limits.fastGap;
        }
        run = together && hits[k].t - hits[k - 1].t < limits.fastGap ? run + 1 : 1;
        longest = Math.max(longest, run);
      }
      if (flat || longest > limits.maxRepeat) continue;
      if (turns * 10 + span < bestCost) {
        best = g;
        bestCost = turns * 10 + span;
      }
    }
    if (best < 0) return null;
    groups.splice(best, 2, [...groups[best], ...groups[best + 1]]);
  }
  return groups;
}

/** Which thumb plays a lane: 0 left, 1 right, undefined for the middle of five. */
function thumbOf(lane: number, laneCount: number): 0 | 1 | undefined {
  if (laneCount % 2 && lane === (laneCount - 1) / 2) return undefined;
  return lane < laneCount / 2 ? 0 : 1;
}

/** Cost of a fast pair of different notes that one thumb would have to play alone. */
const ONE_THUMB_COST = 0.6;

/** A pair switched this often in one bar is a trill, not a passing flick. */
const TRILL_SWITCHES = 3;
/** Guitar: what a trill left on one thumb costs. It outweighs a lane or two of pitch range. */
export const TRILL_THUMB_COST = 4;

/**
 * Bass: a note that would be a third fast strike on one lane steps to the lane
 * beside it, the way its pitch went. Two hand positions meeting mid-run can
 * otherwise put different pitches on one lane, and it reads (and plays) as a
 * repeat of one note.
 */
export function stepAside<T extends { t: number }>(
  hits: readonly T[],
  lanes: readonly number[],
  laneCount: number,
  /** True when note `k` is at least as high as the one before it. */
  rises: (k: number) => boolean,
  limits: SpeedLimits = BASS_LIMITS,
  /** True when note `k` is written on the lane of the one before: a real repeat stays. */
  repeat: (k: number) => boolean = () => false,
): number[] {
  const out = [...lanes];
  let run = 1;
  for (let k = 1; k < hits.length; k++) {
    const same = hits[k].t - hits[k - 1].t < limits.jackGap && out[k] === out[k - 1];
    run = same ? run + 1 : 1;
    if (run <= limits.maxRepeat || (repeat(k) && out[k] === out[k - 1])) continue;
    const lane = out[k];
    const step = rises(k) ? 1 : -1;
    out[k] = lane + step >= 0 && lane + step < laneCount ? lane + step : lane - step;
    run = 1;
  }
  return out;
}

/**
 * Lanes for a bass line, bar by bar. All the notes of a bar share one hand
 * position (higher note, further right; same note, same lane), and the same set
 * of notes always gets the same position again. A bar with a note or two too
 * many lets close pitches share a lane; with more than that it is split until
 * each part fits.
 */
export function bassLanes(
  hits: readonly Slot[],
  laneCount: number,
  phase: number,
  home: (pitch: number) => number,
  patterns?: PatternBars,
  limits: SpeedLimits = BASS_LIMITS,
  /** Bass and guitar: fast pairs straddle the two thumbs where the contour allows. */
  twoThumbs = false,
  /** Cost of a one-thumb trill; bass treats it like any other fast pair. */
  trillCost = ONE_THUMB_COST,
  /** Guitar: a fast run keeps moving, one lane per pitch change (`shareLanes`). */
  noFlat = false,
): number[][] {
  const length = patterns?.length ?? 16;
  const origin = patterns?.starts[0] ?? phase * 4;
  // Pickups and odd bars fall outside the pattern bars and are counted as their own.
  const barOf = (i: number): string => {
    let b = patterns ? patterns.starts.length - 1 : -1;
    while (b >= 0 && patterns!.starts[b] > i) b--;
    return `${b}:${Math.floor((i - (b < 0 ? origin : patterns!.starts[b])) / length)}`;
  };

  // A note with no known pitch repeats the one before it.
  let known = hits.find((h) => h.root >= 0)?.root ?? -1;
  const pitches = hits.map((h) => (known = h.root >= 0 ? h.root : known));
  const chosen = new Map<string, Map<number, number>>();
  const out: number[][] = [];
  let prevPitch = -1;
  let prevLane = 1;
  let prevMap = new Map<number, number>();

  const position = (from: number, groups: number[][]): Map<number, number> => {
    const set = groups.flat();
    const key = groups.map((g) => g.join('+')).join(',');
    // Each different pair of notes this bar plays back to back, fast, and how often.
    const pairs = new Map<string, [number, number, number]>();
    for (let k = from + 1; twoThumbs && k < hits.length && barOf(hits[k].i) === barOf(hits[from].i); k++) {
      const [a, b] = [pitches[k - 1], pitches[k]];
      if (a === b || !set.includes(a) || !set.includes(b) || hits[k].t - hits[k - 1].t >= limits.fastGap) continue;
      const pair = a < b ? `${a}:${b}` : `${b}:${a}`;
      pairs.set(pair, [a, b, (pairs.get(pair)?.[2] ?? 0) + 1]);
    }
    // A bar that trills these notes may need its own position (guitar).
    const trills = trillCost === ONE_THUMB_COST ? [] : [...pairs].filter(([, p]) => p[2] >= TRILL_SWITCHES).map(([k]) => k);
    const cacheKey = trills.length ? `${key}|${trills.sort().join(',')}` : key;
    let map = chosen.get(cacheKey);
    if (map) return map;
    let best: number[] = [];
    let bestCost = Infinity;
    for (const spots of positions(groups.length, laneCount)) {
      const lanes = groups.flatMap((g, k) => g.map(() => spots[k]));
      let cost = 0;
      set.forEach((p, i) => {
        if (p >= 0) cost += Math.abs(lanes[i] - home(p));
        // Stay where the hand already was for a note it just played.
        const was = prevMap.get(p);
        if (was !== undefined) cost += 1.5 * Math.abs(lanes[i] - was);
        if (i && lanes[i] !== lanes[i - 1]) {
          // Wide leaps look wide, steps look like steps.
          const wide = p - set[i - 1] >= 7;
          if (wide !== lanes[i] - lanes[i - 1] > 1) cost += 0.6;
        }
      });
      let trilled = 0;
      for (const [a, b, switches] of pairs.values()) {
        const [x, y] = [lanes[set.indexOf(a)], lanes[set.indexOf(b)]];
        const thumb = thumbOf(x, laneCount);
        if (x === y || thumb === undefined || thumb !== thumbOf(y, laneCount)) continue;
        if (switches >= TRILL_SWITCHES && trillCost !== ONE_THUMB_COST) trilled += trillCost;
        else cost += ONE_THUMB_COST;
      }
      cost = cost / Math.sqrt(set.length) + trilled;
      // The move into this position must go the way the pitch goes.
      const first = pitches[from];
      if (prevPitch >= 0 && first !== prevPitch) {
        const move = (lanes[set.indexOf(first)] - prevLane) * Math.sign(first - prevPitch);
        cost += move > 0 ? 0 : move === 0 ? 3 : 6;
      }
      if (cost < bestCost - 1e-9) {
        best = lanes;
        bestCost = cost;
      }
    }
    map = new Map(set.map((p, i) => [p, best[i]]));
    chosen.set(cacheKey, map);
    return map;
  };

  const lay = (from: number, to: number): void => {
    const groups = shareLanes(hits.slice(from, to), pitches.slice(from, to), laneCount, limits, noFlat);
    if (!groups) {
      // Split at the bar position nearest the middle, keeping beats together.
      const mid = (hits[from].i + hits[to - 1].i) / 2;
      let cut = from + 1;
      const score = (c: number) => Math.abs(hits[c].i - mid) + ((hits[c].i - origin) % 4 ? 2 : 0);
      for (let c = from + 2; c < to; c++) if (score(c) < score(cut)) cut = c;
      lay(from, cut);
      lay(cut, to);
      return;
    }
    const map = position(from, groups);
    for (let k = from; k < to; k++) {
      prevLane = map.get(pitches[k])!;
      prevPitch = pitches[k];
      out.push([prevLane]);
    }
    prevMap = map;
  };

  for (let from = 0, to = 1; to <= hits.length; to++) {
    if (to < hits.length && barOf(hits[to].i) === barOf(hits[from].i)) continue;
    lay(from, to);
    from = to;
  }
  return out;
}
