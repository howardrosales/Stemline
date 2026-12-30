/**
 * Where the drum bars start, as grid line numbers.
 *
 * The shared grid is tracked from the audio, and on a busy, syncopated kit it
 * can sit a 16th away from the real beat. The beat model's downbeats (Beat This,
 * in analysis.json) are a second, stronger witness, so the drum chart counts its
 * bars from them: which hit is "on the beat" decides what survives thinning,
 * where hi-hats go and which bars are compared as repeats.
 */

/** A bar is at least this many grid lines (half a 4/4 bar, for half-time grids). */
const MIN_BAR = 8;
/** Share of downbeat gaps that must agree before the downbeats are believed. */
const MIN_AGREEMENT = 0.6;

/**
 * Ascending bar starts covering every line: the first is at or before line 0,
 * the last at or after the end. `phase` (beat 0..3) is used when the song has
 * no usable downbeats.
 */
export function drumBarStarts(
  lines: readonly number[],
  downbeats: readonly number[],
  period: number,
  phase: number,
): number[] {
  const step = period / 4;
  const sorted = [...downbeats]
    .filter((d) => lines.length && d >= lines[0] - step && d <= lines[lines.length - 1] + step)
    .sort((a, b) => a - b);
  const nearest = (times: readonly number[]): number[] => {
    let at = 0;
    return times.map((t) => {
      while (at + 1 < lines.length && Math.abs(lines[at + 1] - t) <= Math.abs(lines[at] - t)) at++;
      return at;
    });
  };
  // The usual distance from a downbeat to its line (a circular mean), taken out
  // before rounding: otherwise an offset near half a 16th flips bar to bar.
  let x = 0;
  let y = 0;
  nearest(sorted).forEach((line, k) => {
    const angle = (2 * Math.PI * (sorted[k] - lines[line])) / step;
    x += Math.cos(angle);
    y += Math.sin(angle);
  });
  const offset = (Math.atan2(y, x) / (2 * Math.PI)) * step;
  const marks = [...new Set(nearest(sorted.map((d) => d - offset)))];

  const found = songBar(marks, MIN_BAR, 4);
  return barsFromMarks(found?.marks ?? [phase * 4], found?.size ?? 16, lines.length);
}

/**
 * The bar length and the downbeats to build it from. The beat model often marks
 * every half bar of a 4/4 song for a stretch; when enough of the song shows whole
 * bars, those set the bar lines and the half-bar marks are ignored.
 * `beat` is the number of mark units in one beat.
 */
export function songBar(
  marks: readonly number[],
  min: number,
  beat: number,
): { size: number; marks: readonly number[] } | null {
  const size = commonBar(marks, min);
  const half = beat * 2;
  const full = beat * 4;
  if (size === null || size === half) {
    const gaps = marks.slice(1).map((m, i) => m - marks[i]);
    const halves = gaps.filter((g) => g === half).length;
    const fulls = gaps.filter((g) => g === full).length;
    // Whole bars must cover a quarter of what the two readings cover together.
    if (halves && fulls * full * 3 >= halves * half && halves + fulls >= Math.max(3, gaps.length * MIN_AGREEMENT)) {
      // Only two whole bars in a row place the bar line: a lone gap can be a missed mark.
      const whole = (i: number) => marks[i + 1] - marks[i] === full;
      const trusted = marks.filter((_, i) => [i - 2, i - 1, i].some((k) => whole(k) && whole(k + 1)));
      if (trusted.length) return { size: full, marks: trusted };
    }
  }
  return size === null ? null : { size, marks };
}

/**
 * The bar length most downbeat gaps agree on, or null when the downbeats cannot
 * be believed. Gaps under `min` are doubled-up detections, not bars.
 */
export function commonBar(marks: readonly number[], min: number): number | null {
  const gaps = marks.slice(1).map((m, i) => m - marks[i]);
  const counts = new Map<number, number>();
  for (const g of gaps) if (g >= min) counts.set(g, (counts.get(g) ?? 0) + 1);
  const [size, seen] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  return gaps.length >= 3 && seen >= gaps.length * MIN_AGREEMENT ? size : null;
}

/**
 * Ascending bar starts built from downbeat positions, in any unit (grid lines or
 * beats): the first is at or before 0, the last is past `end`. Bars the model
 * skipped are filled in and a stray downbeat is ignored, but a short or odd bar
 * is believed when the next downbeat lands a whole bar after it. Without that,
 * one 2/4 bar left every later bar line half a bar out.
 */
export function barsFromMarks(marks: readonly number[], bar: number, end: number): number[] {
  const anchors = marks.length ? marks : [0];
  let first = anchors[0];
  while (first > 0) first -= bar;

  const all = [...anchors, end + bar];
  const starts = [first];
  for (let k = 0; k < all.length; k++) {
    const mark = all[k];
    // Fill bars the model skipped.
    while (mark - starts[starts.length - 1] >= bar * 1.5) starts.push(starts[starts.length - 1] + bar);
    const gap = mark - starts[starts.length - 1];
    const confirmed = k + 1 < marks.length && all[k + 1] - mark === bar;
    if (gap >= bar * 0.75 || (gap > 0 && confirmed)) starts.push(mark);
  }
  return starts;
}

/** Index of the bar holding grid line `i`. */
export function barOfLine(starts: readonly number[], i: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= i) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}
