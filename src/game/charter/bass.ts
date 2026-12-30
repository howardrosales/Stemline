/**
 * Bass charting rules: what a hand charter does that the shared pitched
 * pipeline does not.
 *
 *   - one note at a time: the transcription is cleaned before it is believed;
 *   - two-thumb speed limits, thinned the same way every time a bar repeats;
 *   - "hand positions": the same notes always sit on the same lanes, and up the
 *     neck is always to the right.
 */
import type { PatternBars, SourceEvent } from './common';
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
} as const;

const SAME_ONSET_SEC = 0.045;

/**
 * A bass line sounds one note at a time. Where the transcription reports
 * several at once, the extras are overtones or ghosts: the loudest is kept, the
 * lower one on a tie (the fundamental).
 */
export function cleanBassEvents(events: readonly SourceEvent[]): SourceEvent[] {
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
    if (louder > 0 || (louder === 0 && (e.pitch ?? 0) < (kept.pitch ?? 0))) out[out.length - 1] = e;
  }
  return out;
}

/* ------------------------------- speed limits ------------------------------ */

interface Timed {
  t: number;
  root: number;
}

/** Can `add` join the sorted, already playable `kept`? */
function playable(kept: readonly Timed[], add: Timed): boolean {
  const { minGap, burst, sustained, fastGap, maxRun, maxRepeat } = BASS_LIMITS;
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
    same = all[i].root === all[i - 1].root ? same + 1 : 1;
    if (same > maxRepeat) return false;
  }
  return true;
}

function insert(list: Timed[], item: Timed): void {
  let at = list.length;
  while (at > 0 && list[at - 1].t > item.t) at--;
  list.splice(at, 0, item);
}

/** The pulse stays first: bar line, beats, 8ths, then 16ths; a new note beats a repeat. */
function weight(inBar: number, changed: boolean): number {
  const metric = inBar === 0 ? 8 : inBar % 4 === 0 ? 6 : inBar % 2 === 0 ? 4 : 2;
  return metric + (changed ? 1 : 0);
}

/**
 * Switches off the notes two thumbs cannot fairly play. Each distinct bar is
 * thinned once, as if it looped, so a repeated riff always loses the same
 * notes; a last pass covers the joins between different bars.
 */
export function limitBassSpeed(slots: Slot[], phase: number, patterns?: PatternBars): void {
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
    const key = on.map((k) => `${k}:${bar[k].root}`).join(' ');
    let keep = decided.get(key);
    if (!keep) {
      keep = new Set<number>();
      const span = bar[length - 1].t - bar[0].t + (bar[length - 1].t - bar[length - 2].t);
      // Enough copies either side to fill the longest window.
      const reps = Math.ceil(4 / span);
      const loop: Timed[] = [];
      const rank = (k: number) => weight(k, changed.has(bar[k]));
      const order = [...on].sort((a, b) => rank(b) - rank(a) || a - b);
      for (const k of order) {
        const trial = [...loop];
        let fits = true;
        for (let r = -reps; fits && r <= reps; r++) {
          const note = { t: bar[k].t - bar[0].t + r * span, root: bar[k].root };
          fits = playable(trial, note);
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
    .map((s, i) => ({ s, w: weight((i - (starts[0] ?? 0) + length * 4) % length, changed.has(s)) }))
    .filter(({ s }) => s.on)
    .sort((a, b) => b.w - a.w || a.s.t - b.s.t);
  for (const { s } of rest) {
    if (playable(kept, s)) insert(kept, { t: s.t, root: s.root });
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

/**
 * Lanes for a bass line, bar by bar. All the notes of a bar share one hand
 * position (higher note, further right; same note, same lane), and the same set
 * of notes always gets the same position again. A bar with more notes than
 * lanes is split until each part fits.
 */
export function bassLanes(
  hits: readonly Slot[],
  laneCount: number,
  phase: number,
  home: (pitch: number) => number,
  patterns?: PatternBars,
): number[][] {
  const length = patterns?.length ?? 16;
  const origin = patterns?.starts[0] ?? phase * 4;
  const barOf = (i: number) => {
    if (!patterns) return Math.floor((i - origin) / length);
    let b = patterns.starts.length - 1;
    while (b >= 0 && patterns.starts[b] > i) b--;
    return b;
  };

  // A note with no known pitch repeats the one before it.
  let known = hits.find((h) => h.root >= 0)?.root ?? -1;
  const pitches = hits.map((h) => (known = h.root >= 0 ? h.root : known));
  const chosen = new Map<string, Map<number, number>>();
  const out: number[][] = [];
  let prevPitch = -1;
  let prevLane = 1;
  let prevMap = new Map<number, number>();

  const position = (from: number, to: number): Map<number, number> => {
    const set = [...new Set(pitches.slice(from, to))].sort((a, b) => a - b);
    const key = set.join(',');
    let map = chosen.get(key);
    if (map) return map;
    let best: number[] = [];
    let bestCost = Infinity;
    for (const lanes of positions(set.length, laneCount)) {
      let cost = 0;
      set.forEach((p, i) => {
        if (p >= 0) cost += Math.abs(lanes[i] - home(p));
        // Stay where the hand already was for a note it just played.
        const was = prevMap.get(p);
        if (was !== undefined) cost += 1.5 * Math.abs(lanes[i] - was);
        if (i) {
          // Wide leaps look wide, steps look like steps.
          const wide = p - set[i - 1] >= 7;
          if (wide !== lanes[i] - lanes[i - 1] > 1) cost += 0.6;
        }
      });
      cost /= Math.sqrt(set.length);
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
    chosen.set(key, map);
    return map;
  };

  const lay = (from: number, to: number): void => {
    if (new Set(pitches.slice(from, to)).size > laneCount) {
      // Split at the bar position nearest the middle, keeping beats together.
      const mid = (hits[from].i + hits[to - 1].i) / 2;
      let cut = from + 1;
      const score = (c: number) => Math.abs(hits[c].i - mid) + ((hits[c].i - origin) % 4 ? 2 : 0);
      for (let c = from + 2; c < to; c++) if (score(c) < score(cut)) cut = c;
      lay(from, cut);
      lay(cut, to);
      return;
    }
    const map = position(from, to);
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
