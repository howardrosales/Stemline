/**
 * Turns the beat model's output (Beat This, `beats` and `downbeats` in
 * analysis.json) into the charter's beat grid and bar lines.
 *
 * A hand-made chart starts with the tempo map: every beat on the music and bar
 * lines on the "one". The model is the best witness for both, but its raw list
 * cannot be charted on directly, so it is tidied first:
 *   - times come on a 20 ms frame grid: each beat is fitted to its neighbours;
 *   - a stretch read at double or half time is put back on the main pulse;
 *   - missed beats are filled in and stray ones dropped;
 *   - a real tempo change (a new steady pulse) is followed, not walked over;
 *   - the tempo is folded into the 70-170 BPM range the note rules assume;
 *   - the grid is extended to both ends of the song.
 * When too much of it had to be invented, `cleanBeats` returns null and the
 * charter tracks the audio itself.
 */
import { median } from './common';
import { barsFromMarks, songBar } from './drumBars';

const MIN_BEATS = 16;
/** Share of the tidied beats that must come from the model. */
const MIN_REAL = 0.75;
/** The model must cover at least this share of the song. */
const MIN_SPAN = 0.5;
/** A beat further than this from its neighbours' line is a real tempo step. */
const MAX_SMOOTH_SEC = 0.03;
/** Gaps that must agree before they count as a new tempo (three bars of 4/4). */
const NEW_TEMPO_BEATS = 12;
/** Share of gaps that must sit at double speed before that pulse wins over the usual one. */
const MIN_FAST_SHARE = 0.4;

export interface CleanBeats {
  /** Beat times from about 0 to `end` (s). */
  beats: number[];
  /** Usual seconds per beat. */
  period: number;
}

/**
 * The tempo of the gaps starting at `times[from]` when they are a steady new
 * pulse, else null. Small drift is followed beat by beat already, and double,
 * half or triplet time is a reading of the same tempo, so neither counts.
 */
function newTempo(times: readonly number[], from: number, ref: number): number | null {
  if (from + NEW_TEMPO_BEATS >= times.length) return null;
  const gaps = Array.from({ length: NEW_TEMPO_BEATS }, (_, k) => times[from + k + 1] - times[from + k]);
  const pulse = median(gaps);
  const ratio = pulse / ref;
  if ((ratio > 0.8 && ratio < 1.2) || ratio < 0.56 || ratio > 1.8) return null;
  // Exactly 3:2 or 2:3 is the model hearing triplets; a band changing speed rarely lands that close.
  const mean = (times[from + NEW_TEMPO_BEATS] - times[from]) / NEW_TEMPO_BEATS;
  if (Math.abs(mean / ref / 1.5 - 1) < 0.012 || Math.abs((mean / ref) * 1.5 - 1) < 0.012) return null;
  return gaps.every((g) => Math.abs(g - pulse) < pulse * 0.08) ? pulse : null;
}

/**
 * The pulse the song is counted in. When the model reads long stretches at half
 * time and others at full, only the full pulse holds both.
 */
function mainPulse(gaps: readonly number[]): number {
  // Beat times sit on a 20 ms grid: average the gaps around the median.
  const middle = median([...gaps]);
  const close = gaps.filter((g) => Math.abs(g - middle) <= middle * 0.08);
  const usual = close.reduce((sum, g) => sum + g, 0) / close.length;
  const fast = usual / 2;
  if (fast < 60 / 170) return usual;
  let count = 0;
  let run = 0;
  for (let i = 0; i <= gaps.length; i++) {
    if (i < gaps.length && Math.abs(gaps[i] - fast) < fast * 0.12) run++;
    else {
      // Scattered doubled detections are noise: only whole stretches count.
      if (run >= 8) count += run;
      run = 0;
    }
  }
  return count >= gaps.length * MIN_FAST_SHARE ? fast : usual;
}

/**
 * Follow the pulse through `times`, starting from `times[0]`. Returns the beats
 * after it: `real` marks those the model reported.
 */
function follow(times: readonly number[], period: number): Array<{ t: number; real: boolean }> {
  const out: Array<{ t: number; real: boolean }> = [];
  let last = times[0];
  let ref = period;
  for (let i = 1; i < times.length; ) {
    if (times[i - 1] === last) ref = newTempo(times, i - 1, ref) ?? ref;
    // The reported beat closest to where the next one is due.
    let best = -1;
    let j = i;
    for (; j < times.length && times[j] - last <= ref * 1.3; j++) {
      if (times[j] - last < ref * 0.7) continue;
      if (best < 0 || Math.abs(times[j] - last - ref) < Math.abs(times[best] - last - ref)) best = j;
    }
    if (best >= 0) {
      ref = 0.8 * ref + 0.2 * (times[best] - last);
      last = times[best];
      out.push({ t: last, real: true });
      i = best + 1;
      continue;
    }
    if (j >= times.length) break;
    // A gap: step across it in whole beats if the next report fits, else keep
    // walking at the current tempo until the model and the pulse meet again.
    const gap = times[j] - last;
    const whole = Math.round(gap / ref);
    if (whole >= 2 && Math.abs(gap / whole - ref) < ref * 0.12) {
      // One midpoint between two detections is half time, not guesswork.
      for (let k = 1; k < whole; k++) out.push({ t: last + (gap * k) / whole, real: whole === 2 });
      last = times[j];
      out.push({ t: last, real: true });
    } else {
      last += ref;
      out.push({ t: last, real: false });
    }
    i = j;
    while (i < times.length && times[i] - last < ref * 0.7) i++;
  }
  return out;
}

/** Fit each beat to a straight line through its neighbours. */
function smooth(beats: readonly number[]): number[] {
  return beats.map((t, i) => {
    const lo = Math.max(0, i - 3);
    const hi = Math.min(beats.length - 1, i + 3);
    const n = hi - lo + 1;
    const mx = (lo + hi) / 2;
    let my = 0;
    for (let k = lo; k <= hi; k++) my += beats[k] / n;
    let num = 0;
    let den = 0;
    for (let k = lo; k <= hi; k++) {
      num += (k - mx) * (beats[k] - my);
      den += (k - mx) ** 2;
    }
    const fit = my + (den ? num / den : 0) * (i - mx);
    return Math.abs(fit - t) <= MAX_SMOOTH_SEC ? fit : t;
  });
}

const near = (sorted: readonly number[], t: number, reach: number): boolean => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < t - reach) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo] <= t + reach;
};

/**
 * Half the beats: the half that holds the downbeats. An odd bar in a fast song
 * moves the downbeats to the other half, so the count restarts there (one longer
 * beat) once three downbeats in a row agree.
 */
function everyOther(beats: readonly number[], downbeats: readonly number[], period: number): number[] {
  const ones = [...downbeats].sort((a, b) => a - b);
  const marks = beats.flatMap((t, i) => (near(ones, t, period * 0.3) ? [i] : []));
  const settled = marks.filter(
    (m, k) => k + 2 < marks.length && marks[k + 1] % 2 === m % 2 && marks[k + 2] % 2 === m % 2,
  );
  const odd = marks.filter((m) => m % 2 === 1).length;
  let keep = settled.length ? settled[0] % 2 : Number(odd * 2 > marks.length);
  const turns = new Set(settled);
  const out: number[] = [];
  beats.forEach((t, i) => {
    if (turns.has(i) && i % 2 !== keep) {
      keep = i % 2;
      out.pop();
    }
    if (i % 2 === keep) out.push(t);
  });
  return out;
}

export function cleanBeats(raw: readonly number[], downbeats: readonly number[], end: number): CleanBeats | null {
  const times: number[] = [];
  for (const t of [...raw].filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b)) {
    if (!times.length || t - times[times.length - 1] > 0.15) times.push(t);
  }
  if (times.length < MIN_BEATS) return null;
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const usual = mainPulse(gaps);
  // Start from the first place where four beats in a row agree with the song.
  const anchor = gaps.findIndex((_, i) => i + 4 <= gaps.length && gaps.slice(i, i + 4).every((g) => Math.abs(g - usual) < usual * 0.1));
  if (anchor < 0) return null;

  const after = follow(times.slice(anchor), usual);
  const before = follow(times.slice(0, anchor + 1).reverse().map((t) => -t), usual)
    .map((b) => ({ t: -b.t, real: b.real }))
    .reverse();
  const all = [...before, { t: times[anchor], real: true }, ...after];
  if (all.filter((b) => b.real).length < all.length * MIN_REAL) return null;
  if (all[all.length - 1].t - all[0].t < end * MIN_SPAN) return null;

  let beats = smooth(all.map((b) => b.t));
  let period = median(beats.slice(1).map((t, i) => t - beats[i]));
  // The same range the audio tracker works in: a 16th must stay a playable unit.
  while (period < 60 / 170) {
    beats = everyOther(beats, downbeats, period);
    period *= 2;
  }
  // Quantised beat times put a song at exactly 70 a hair either side of it.
  while (period > (60 / 70) * 1.01) {
    beats = beats.flatMap((t, i) => (i + 1 < beats.length ? [t, (t + beats[i + 1]) / 2] : [t]));
    period /= 2;
  }

  // Run the pulse out to both ends, at the tempo found there.
  const edge = (from: number, to: number) => (to > from ? (beats[to] - beats[from]) / (to - from) : period);
  const head = edge(0, Math.min(8, beats.length - 1));
  const tail = edge(Math.max(0, beats.length - 9), beats.length - 1);
  while (beats[0] - head > 0) beats.unshift(beats[0] - head);
  while (beats[beats.length - 1] + tail < end) beats.push(beats[beats.length - 1] + tail);
  return { beats, period };
}

export interface Bars {
  /** Beat numbers where the song's bars start. */
  starts: number[];
  /** Usual beats per bar. */
  size: number;
}

/** Bar lines on the grid from the model's downbeats, or null when they do not agree. */
export function barsFromDownbeats(beats: readonly number[], period: number, downbeats: readonly number[]): Bars | null {
  const marks: number[] = [];
  let at = 0;
  for (const d of [...downbeats].sort((a, b) => a - b)) {
    while (at + 1 < beats.length && Math.abs(beats[at + 1] - d) <= Math.abs(beats[at] - d)) at++;
    if (Math.abs(beats[at] - d) <= period * 0.35 && marks[marks.length - 1] !== at) marks.push(at);
  }
  const found = songBar(marks, 2, 1);
  if (!found || found.size > 12) return null;
  const starts = barsFromMarks(found.marks, found.size, beats.length - 1).filter((b) => b >= 0 && b < beats.length);
  return { starts, size: found.size };
}

/**
 * The stretches compared as repeats, as grid line numbers. Very short bars are
 * paired and long ones halved, so a pattern is about as long as a 4/4 bar.
 */
export function patternBars(bars: Bars, lines: number): { starts: number[]; length: number } {
  const { starts, size } = bars;
  let units = starts;
  let beats = size;
  if (size <= 2) {
    units = starts.filter((_, i) => i % 2 === 0);
    beats = size * 2;
  } else if (size === 6 || size === 8 || size === 12) {
    units = starts.flatMap((s, i) => ((starts[i + 1] ?? Infinity) - s >= size ? [s, s + size / 2] : [s]));
    beats = size / 2;
  }
  const length = beats * 4;
  const whole = units
    .map((b, i) => ({ line: b * 4, span: ((units[i + 1] ?? b + beats) - b) * 4 }))
    .filter((u) => u.span === length && u.line + length <= lines);
  return { starts: whole.map((u) => u.line), length };
}
