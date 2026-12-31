/**
 * What a hand charter does for piano, using what the transcription (Transkun)
 * knows: which keys were struck, which together, how hard, and which is on top.
 *   - the notes are the keys that were struck: the audio only says the stem is
 *     really playing there, so a soft or pedalled attack is not lost;
 *   - a chord is made of keys struck together, never of keys still ringing;
 *   - the two hands merely coinciding is a two-thumb hit only on the strong
 *     beats (or when it is hit hard), so chords stay an event;
 *   - quiet accompaniment is left off the off-16ths, accents survive thinning;
 *   - a sustain is a key that was really held down, never just a ringing stem;
 *   - chords use one thumb each side; single notes are hand positions, shared
 *     with bass and guitar (`bass.ts`), as are the two-thumb speed limits.
 */
import { BASS_LIMITS, bassDynamics, bassLanes } from './bass';
import type { SpeedLimits } from './bass';
import type { PatternBars, SourceEvent } from './common';
import { STROKE_SEC, strokeAt } from './guitar';
import type { Slot } from './pitched';

/** Standard piano: the same ceilings a thumb gets on bass. */
export const PIANO_LIMITS: SpeedLimits = { ...BASS_LIMITS };

/** Off-beat chords closer than this to another chord become single notes (s). */
const CHORD_PUMP_SEC = 0.3;

/** A sustain needs the key held at least this long (beats). */
const HOLD_KEY_BEATS = 1.2;
/** A sustain that would end up shorter than this is a tap (beats). */
const HOLD_MIN_BEATS = 0.9;
/** Rest between letting go and the next note (beats). A chord lifts both thumbs. */
const RELEASE_BEATS = { single: 0.25, chord: 0.5 } as const;

/**
 * The note that carries the tune: the highest. A bare octave on top (nothing
 * struck between the two) is a doubling or a ghost and is ignored. With other
 * keys between them it is the top of a chord voicing (A C E A), and it counts.
 * `voiced: false` is the older reading, for charts made before
 * `PIANO_KEYS_REVISION`.
 */
export function melodyNote(pitches: readonly number[], voiced = true): number {
  const sorted = [...pitches].sort((a, b) => a - b);
  for (let k = sorted.length - 1; k >= 0; k--) {
    const top = sorted[k];
    const doubled = sorted.includes(top - 12) && !(voiced && sorted.some((p) => p > top - 12 && p < top));
    if (!doubled) return top;
  }
  return sorted[sorted.length - 1] ?? -1;
}

/** How long the longest key of this pitch stays down (s); 0 when unknown. */
function keyDown(keys: readonly SourceEvent[], pitch: number): number {
  let longest = 0;
  for (const e of keys) if (e.pitch === pitch) longest = Math.max(longest, (e.offset ?? e.onset) - e.onset);
  return longest;
}

/**
 * Sustain length (s) for a struck note or chord, 0 for a tap. All times in
 * seconds: `held` is how long the key stays down, `ring` how long the stem is
 * heard, `gap` the time to the next note.
 */
export function pianoHold(held: number, ring: number, gap: number, period: number, chord: boolean): number {
  if (held < period * HOLD_KEY_BEATS) return 0;
  const room = gap - period * (chord ? RELEASE_BEATS.chord : RELEASE_BEATS.single);
  const len = Math.min(held, ring, room, 11 * period);
  return len >= period * HOLD_MIN_BEATS ? len : 0;
}

/** Keys this close to the loudest one of a grid line are struck with it (s). */
const ROLL_SEC = 0.05;
/** Furthest a key may sit from the grid line it is charted on (s). */
const REACH_SEC = 0.07;
/** Largest constant offset between the keys and the grid that is taken out (s). */
const MAX_LAG_SEC = 0.05;

/** Different notes, octaves counted once. */
const noteCount = (pitches: readonly number[]) => new Set(pitches.map((p) => p % 12)).size;

/** `chord`: a triad, or two notes far enough apart to be two hands. `dyad`: only two notes. */
function shapeOfKeys(pitches: readonly number[]): { chord: boolean; dyad: boolean } {
  const notes = noteCount(pitches);
  const chord = notes >= 3 || (notes === 2 && Math.max(...pitches) - Math.min(...pitches) >= 7);
  return { chord, dyad: chord && notes === 2 };
}

/** The keys struck at `t`, or else the ringing one that names the pitch. */
export function pianoHarmony(
  sorted: SourceEvent[],
  t: number,
): { root: number; chord: boolean; dyad: boolean } {
  const stroke = strokeAt(sorted, t);
  // Nothing struck here: a ringing (pedalled) note may name the pitch, never a chord.
  const near = stroke.length ? stroke : sorted.filter((e) => e.onset <= t + 0.02 && (e.offset ?? e.onset) >= t + 0.04);
  const pitches = near.flatMap((e) => (e.pitch === undefined ? [] : [e.pitch]));
  if (!pitches.length) return { root: -1, chord: false, dyad: false };
  const shape = stroke.length ? shapeOfKeys(pitches) : { chord: false, dyad: false };
  return { root: melodyNote(pitches), ...shape };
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

/**
 * Puts the transcribed keys on the grid. Each key belongs to its nearest 16th
 * line only, so one stroke can never make two notes. A line with a key on it is
 * a note when the stem is audible there; a line without one is not (a peak no
 * key explains is bleed or pedal noise). A ghost stroke also needs the audio to
 * have found it, and never lands on an off-16th. `sorted` is in onset order.
 */
export function pianoStrikes(
  slots: Slot[],
  sorted: readonly SourceEvent[],
  period: number,
  gate: number,
): void {
  const reach = Math.min(REACH_SEC, period / 8);
  const lines: SourceEvent[][] = slots.map(() => []);
  /** How far after its nearest grid line each key was struck (negative: before). */
  const late: number[] = [];
  let i = 0;
  for (const e of sorted) {
    while (i + 1 < slots.length && Math.abs(slots[i + 1].t - e.onset) <= Math.abs(slots[i].t - e.onset)) i++;
    late.push(slots.length ? e.onset - slots[i].t : Infinity);
  }
  // The grid is lined up on audio peaks, which trail a soft attack: match the
  // keys with that constant offset taken out, or a whole part can miss its lines.
  const near = late.filter((d) => Math.abs(d) <= reach * 1.5).sort((a, b) => a - b);
  const lag = Math.max(-MAX_LAG_SEC, Math.min(MAX_LAG_SEC, near[near.length >> 1] ?? 0));
  i = 0;
  for (const e of sorted) {
    const t = e.onset - lag;
    while (i + 1 < slots.length && Math.abs(slots[i + 1].t - t) <= Math.abs(slots[i].t - t)) i++;
    if (slots.length && Math.abs(slots[i].t - t) <= reach) lines[i].push(e);
  }

  const marks = [...bassDynamics(pianoStrokes(sorted))];
  slots.forEach((s, k) => {
    const keys = lines[k];
    let loudest = keys[0];
    for (const e of keys) if ((e.velocity ?? 0) > (loudest.velocity ?? 0)) loudest = e;
    const pitches = keys.flatMap((e) =>
      e.pitch !== undefined && Math.abs(e.onset - loudest.onset) <= ROLL_SEC ? [e.pitch] : [],
    );
    // The stroke's mark: a stroke starts at most STROKE_SEC before any of its keys.
    const mark =
      loudest && marks.find(([m]) => loudest.onset - m.onset >= 0 && loudest.onset - m.onset <= STROKE_SEC)?.[1];
    const audible = s.t >= 0 && s.level > gate * 0.5;
    const ghost = mark === 'ghost' && (!s.on || k % 2 === 1);
    s.on = pitches.length > 0 && audible && !ghost;
    // Off too when it is not a note, so a repeated bar cannot vote one in.
    s.heard = s.backed = s.on;
    s.accent = s.on && mark === 'accent';
    s.root = s.on ? melodyNote(pitches) : -1;
    s.keys = s.on ? noteCount(pitches) : 0;
    // Both models heard a key of this stroke: it outlasts an unsure one when thinning.
    s.confirmed = s.on && keys.some((e) => (e.agree ?? 0) >= 2);
    // A single note is held as long as its melody key; a chord only while the
    // bottom key is down too.
    s.keySec = s.on ? keyDown(keys, s.root) : 0;
    s.chordSec = s.on ? Math.min(s.keySec, keyDown(keys, Math.min(...pitches))) : 0;
    const shape = s.on ? shapeOfKeys(pitches) : { chord: false, dyad: false };
    s.chord = shape.chord;
    s.dyad = shape.dyad;
  });
}

/** Where slot `i` sits in its bar, and how long that bar is (16ths). */
function inBar(i: number, phase: number, patterns?: PatternBars): { at: number; length: number } {
  const length = patterns?.length ?? 16;
  let origin = patterns?.starts[0] ?? phase * 4;
  for (const start of patterns?.starts ?? []) if (start <= i) origin = start;
  return { at: (((i - origin) % length) + length) % length, length };
}

/** Typical length of a 16th between the hits, so the same spacing always reads the same. */
function sixteenthSec(hits: readonly Slot[]): number {
  const steps = hits.slice(1).map((h, k) => (h.t - hits[k].t) / (h.i - hits[k].i));
  steps.sort((a, b) => a - b);
  return steps[steps.length >> 1] ?? 0;
}

/**
 * Which of the surviving chords stay two-thumb hits. Run after the speed limits.
 *   - never inside a 16th run, nor opening one;
 *   - a two-note chord only on the bar line, the half bar, or an accented beat;
 *   - no chord pumping: an off-beat chord right beside another one is a single.
 */
export function decidePianoChords(hits: Slot[], phase: number, patterns?: PatternBars): void {
  const step = sixteenthSec(hits);
  const where = hits.map((h) => inBar(h.i, phase, patterns));
  const allowed = hits.map((h, k) => {
    if (!h.chord) return false;
    const prev = hits[k - 1];
    const opensRun = hits[k + 1]?.i === h.i + 1 && hits[k + 2]?.i === h.i + 2;
    const { at, length } = where[k];
    const strong = at === 0 || (length >= 16 && at === length / 2) || (at % 4 === 0 && Boolean(h.accent));
    return (!prev || h.i - prev.i > 1) && !opensRun && (!h.dyad || strong);
  });
  // Judged on `allowed`, so a chord already ruled out cannot cost its neighbour.
  hits.forEach((h, k) => {
    const beside = (j: number) =>
      allowed[j] && Math.abs(hits[j].i - h.i) * step <= CHORD_PUMP_SEC + 0.01;
    h.chord = allowed[k] && (where[k].at % 4 === 0 || !(beside(k - 1) || beside(k + 1)));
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
