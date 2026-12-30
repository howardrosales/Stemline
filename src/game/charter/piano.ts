/**
 * What a hand charter does for piano, using what the transcription (Transkun)
 * knows: which keys were struck together, how hard, and which note is on top.
 *   - a chord is made of keys struck together, never of keys still ringing;
 *   - the two hands merely coinciding is a two-thumb hit only on the strong
 *     beats (or when it is hit hard), so chords stay an event;
 *   - quiet accompaniment is left off the off-16ths, accents survive thinning;
 *   - chords use one thumb each side; single notes are hand positions, shared
 *     with bass and guitar (`bass.ts`), as are the two-thumb speed limits.
 */
import { BASS_LIMITS, bassLanes } from './bass';
import type { SpeedLimits } from './bass';
import type { PatternBars, SourceEvent } from './common';
import { STROKE_SEC, strokeAt } from './guitar';
import type { Slot } from './pitched';

/** Standard piano: the same ceilings a thumb gets on bass. */
export const PIANO_LIMITS: SpeedLimits = { ...BASS_LIMITS };

/** Off-beat chords closer than this to another chord become single notes (s). */
const CHORD_PUMP_SEC = 0.3;

/** The note that carries the tune: the highest, ignoring an octave doubling or ghost. */
export function melodyNote(pitches: readonly number[]): number {
  const sorted = [...pitches].sort((a, b) => a - b);
  for (let k = sorted.length - 1; k >= 0; k--) if (!sorted.includes(sorted[k] - 12)) return sorted[k];
  return sorted[sorted.length - 1] ?? -1;
}

/**
 * The keys struck at `t`. `chord`: a triad, or two notes far enough apart to be
 * two hands. `dyad`: that chord is only two different notes.
 */
export function pianoHarmony(
  sorted: SourceEvent[],
  t: number,
): { root: number; chord: boolean; dyad: boolean } {
  const stroke = strokeAt(sorted, t);
  // Nothing struck here: a ringing (pedalled) note may name the pitch, never a chord.
  const near = stroke.length ? stroke : sorted.filter((e) => e.onset <= t + 0.02 && (e.offset ?? e.onset) >= t + 0.04);
  const pitches = near.flatMap((e) => (e.pitch === undefined ? [] : [e.pitch]));
  if (!pitches.length) return { root: -1, chord: false, dyad: false };
  const classes = new Set(pitches.map((p) => p % 12)).size;
  const span = Math.max(...pitches) - Math.min(...pitches);
  const chord = stroke.length > 0 && (classes >= 3 || (classes === 2 && span >= 7));
  return { root: melodyNote(pitches), chord, dyad: chord && classes === 2 };
}

/**
 * One event per stroke, as loud as its loudest key, so a soft inner voice of a
 * chord is not taken for a ghost note. `sorted` is in onset order.
 */
export function pianoStrokes(sorted: readonly SourceEvent[]): SourceEvent[] {
  const out: SourceEvent[] = [];
  let first = -Infinity;
  for (const e of sorted) {
    if (e.onset - first > STROKE_SEC) {
      first = e.onset;
      out.push({ ...e });
      continue;
    }
    const last = out[out.length - 1];
    if ((e.velocity ?? 0) > (last.velocity ?? 0)) last.velocity = e.velocity;
  }
  return out;
}

/** Where slot `i` sits in its bar, and how long that bar is (16ths). */
function inBar(i: number, phase: number, patterns?: PatternBars): { at: number; length: number } {
  const length = patterns?.length ?? 16;
  let origin = patterns?.starts[0] ?? phase * 4;
  for (const start of patterns?.starts ?? []) if (start <= i) origin = start;
  return { at: (((i - origin) % length) + length) % length, length };
}

/**
 * Which of the surviving chords stay two-thumb hits. Run after the speed limits.
 *   - never inside a 16th run, nor opening one;
 *   - a two-note chord only on the bar line, the half bar, or an accented beat;
 *   - no chord pumping: an off-beat chord right beside another one is a single.
 */
export function decidePianoChords(hits: Slot[], phase: number, patterns?: PatternBars): void {
  hits.forEach((h, k) => {
    if (!h.chord) return;
    const prev = hits[k - 1];
    const next = hits[k + 1];
    const opensRun = next?.i === h.i + 1 && hits[k + 2]?.i === h.i + 2;
    const { at, length } = inBar(h.i, phase, patterns);
    const strong = at === 0 || (length >= 16 && at === length / 2) || (at % 4 === 0 && Boolean(h.accent));
    const pumping =
      at % 4 !== 0 && [prev, next].some((n) => n?.chord && Math.abs(n.t - h.t) < CHORD_PUMP_SEC);
    h.chord = (!prev || h.i - prev.i > 1) && !opensRun && (!h.dyad || strong) && !pumping;
  });
}

/**
 * Chords: one thumb on each side of the highway, higher chords further right.
 * Single notes: hand positions, with the top note of a chord sitting on that
 * chord's right lane.
 */
export function pianoLanes(
  hits: readonly Slot[],
  laneCount: number,
  phase: number,
  home: (pitch: number) => number,
  patterns?: PatternBars,
): number[][] {
  const shapes = laneCount >= 5 ? [[0, 3], [1, 3], [1, 4]] : [[0, 2], [1, 2], [1, 3]];
  const shapeOf = (pitch: number) =>
    shapes[pitch < 0 ? 1 : Math.round((home(pitch) / (laneCount - 1)) * (shapes.length - 1))];
  const chordTops = new Set(hits.filter((h) => h.chord && h.root >= 0).map((h) => h.root));
  const singles = bassLanes(
    hits.filter((h) => !h.chord),
    laneCount,
    phase,
    (pitch) => (chordTops.has(pitch) ? shapeOf(pitch)[1] : home(pitch)),
    patterns,
    PIANO_LIMITS,
  );
  let k = 0;
  return hits.map((h) => (h.chord ? [...shapeOf(h.root)] : singles[k++]));
}
