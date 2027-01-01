/**
 * What a hand charter does for piano, using what the transcription (Transkun)
 * knows: which keys were struck, which together, how many, how hard, how far
 * apart, which is on top and how long each stayed down.
 *   - the notes are the keys that were struck: the audio only says the stem is
 *     really playing there, so a soft or pedalled attack is not lost, and a
 *     note is timed to its key, however loosely it sits on the grid;
 *   - every played note is charted: the difficulty is the song's;
 *   - a rolled chord is one chord;
 *   - a chord is made of keys struck together, never of keys still ringing;
 *   - both hands at once is a two-thumb hit; where they merely coincide on one
 *     note each, only on the strong beats (or when hit hard), so it stays an event;
 *   - quiet accompaniment is left off the off-16ths;
 *   - a sustain is a key that was really held down, never just a ringing stem;
 *   - one hand may hold while the other plays: the held key takes an outer lane
 *     and its thumb, the moving part is tapped on the far side;
 *   - repeated bars are sustained alike, and a sustain ends on a 16th line;
 *   - lanes are planned bar by bar (`pianoLanes.ts`).
 */
import { bassDynamics } from './bass';
import type { SpeedLimits } from './bass';
import type { PatternBars, SourceEvent, Strike } from './common';
import { STROKE_SEC, strokeAt } from './guitar';
import type { Slot } from './pitched';
export { pianoLanes } from './pianoLanes';
import { MAX_STRUCK_SHIFT_SEC } from './timing';

/**
 * Standard piano charts what is played, as bass and guitar do: a 16th run or an
 * arpeggio keeps every note, calm sections included. Only what two thumbs cannot
 * physically do is thinned (16ths up to about 180 BPM).
 */
export const PIANO_LIMITS: SpeedLimits = {
  minGap: 0.07,
  burst: 14,
  sustained: 12,
  fastGap: 0.17,
  maxRun: Infinity,
  // A key struck again and again is a real repeat and stays on its lane.
  maxRepeat: Infinity,
  jackGap: 0.17,
  calmRun: Infinity,
};

/** Off-beat chords closer than this to another chord become single notes (s): 16th chugs. */
const CHORD_PUMP_SEC = 0.2;
/** Two keys this far apart (semitones: over a tenth) take two hands. */
export const TWO_HANDS_SEMITONES = 17;
/** Two keys too close to tap when one of them is far off the grid (s). */
const STRAY_GAP_SEC = 0.11;

/** A sustain needs the key held at least this long (beats). */
const HOLD_KEY_BEATS = 1.2;
/** A sustain that would end up shorter than this is a tap (beats). */
const HOLD_MIN_BEATS = 0.9;
/** Rest between letting go and the next note (beats). A chord lifts both thumbs. */
const RELEASE_BEATS = { single: 0.25, chord: 0.5 } as const;
/** Longest sustain (beats). */
const HOLD_MAX_BEATS = 11;
/**
 * How far (of its attack level) the stem may fade and a held key still counts
 * as heard. A piano note decays fast: a whole note is far quieter at its end.
 */
export const KEY_RING_FLOOR = 0.03;

/** Hold with one thumb, play with the other: the key is down this long (beats)... */
const UNDER_KEY_BEATS = 2;
/** ...and the sustain is still this long after trimming (beats). */
const UNDER_MIN_BEATS = 1.75;
/** A sustain may run over the bar line only when the bar is nearly over (beats). */
const UNDER_OVER_BAR_BEATS = 4;
/** The other hand is at least this far from the held key (semitones: a fourth). */
export const HAND_SPLIT = 5;
/** Closest two taps (or the hold and its first tap) may come (s). */
export const UNDER_GAP_SEC = 0.15;
/** The last tap is struck at least this long before letting go (s). */
const UNDER_END_SEC = 0.08;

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
/** Keys this near their grid line set the constant offset (s). */
const LAG_REACH_SEC = 0.07;
/**
 * Every key belongs to its nearest 16th line. Half the widest gap between two
 * lines (a swung beat) is under this share of a beat, so none falls between.
 */
const REACH_BEATS = 0.2;
/** A key this share of the loudest one's velocity counts as just as loud. */
const NEARLY_AS_LOUD = 0.85;
/** Keys this close together are struck at once (s). */
const AT_ONCE_SEC = 0.015;
/** Rolled chord: each key follows the one before within this (s)... */
const ROLL_STEP_SEC = 0.045;
/** ...the whole roll takes no longer than this (s)... */
const ROLL_SPAN_SEC = 0.12;
/** ...and every earlier key is still down this long after the last one (s). */
const ROLL_HELD_SEC = 0.05;
/** A key this long after its grid line may not be heard on it yet (s). */
const LATE_SEC = 0.03;
/** Largest constant offset between the keys and the grid that is taken out (s). */
const MAX_LAG_SEC = 0.05;

/** Different notes, octaves counted once. */
const noteCount = (pitches: readonly number[]) => new Set(pitches.map((p) => p % 12)).size;

const twoHands = (pitches: readonly number[]) =>
  pitches.length > 1 && Math.max(...pitches) - Math.min(...pitches) >= TWO_HANDS_SEMITONES;

/**
 * Both hands full: five keys or more, or four spread over two octaves. Judged on
 * the keys alone, so the same hit is always read the same way.
 */
export function isFullHit(pitches: readonly number[]): boolean {
  if (!twoHands(pitches)) return false;
  const keys = new Set(pitches).size;
  return keys >= 5 || (keys >= 4 && Math.max(...pitches) - Math.min(...pitches) >= 24);
}

/**
 * `chord`: a triad, two notes a fifth or more apart, or the same note in both
 * hands. `dyad`: no more than two different notes.
 */
function shapeOfKeys(pitches: readonly number[]): { chord: boolean; dyad: boolean } {
  const notes = noteCount(pitches);
  const chord =
    notes >= 3 || (notes === 2 && Math.max(...pitches) - Math.min(...pitches) >= 7) || twoHands(pitches);
  return { chord, dyad: chord && notes <= 2 };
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
 * Splits keys (in onset order) into hand movements. A chord rolled from one end
 * to the other is one: its keys follow each other closely and stay down
 * together. A fast run lets each key go, so it stays separate notes.
 */
export function pianoRolls(sorted: readonly SourceEvent[]): SourceEvent[][] {
  const out: SourceEvent[][] = [];
  /** Earliest release in the current group. */
  let up = Infinity;
  for (const e of sorted) {
    const group = out[out.length - 1];
    // Keys landing at once are one movement however short; later ones must overlap.
    const rolled =
      group &&
      (e.onset - group[0].onset <= AT_ONCE_SEC ||
        (e.onset - group[group.length - 1].onset <= ROLL_STEP_SEC &&
          e.onset - group[0].onset <= ROLL_SPAN_SEC &&
          up - e.onset >= ROLL_HELD_SEC));
    if (rolled) group.push(e);
    else {
      out.push([e]);
      up = Infinity;
    }
    up = Math.min(up, e.offset ?? e.onset);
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
  const reach = period * REACH_BEATS;
  const lines: SourceEvent[][][] = slots.map(() => []);
  /** How far after its nearest grid line each key was struck (negative: before). */
  const late: number[] = [];
  let i = 0;
  for (const e of sorted) {
    while (i + 1 < slots.length && Math.abs(slots[i + 1].t - e.onset) <= Math.abs(slots[i].t - e.onset)) i++;
    late.push(slots.length ? e.onset - slots[i].t : Infinity);
  }
  // The grid is lined up on audio peaks, which trail a soft attack: match the
  // keys with that constant offset taken out, or a whole part can miss its lines.
  const close = Math.min(LAG_REACH_SEC, period / 8) * 1.5;
  const near = late.filter((d) => Math.abs(d) <= close).sort((a, b) => a - b);
  const lag = Math.max(-MAX_LAG_SEC, Math.min(MAX_LAG_SEC, near[near.length >> 1] ?? 0));
  i = 0;
  // A roll goes to the line its first key belongs to, so it never splits in two.
  for (const roll of pianoRolls(sorted)) {
    const t = roll[0].onset - lag;
    while (i + 1 < slots.length && Math.abs(slots[i + 1].t - t) <= Math.abs(slots[i].t - t)) i++;
    if (slots.length && Math.abs(slots[i].t - t) <= reach) lines[i].push(roll);
  }

  const marks = [...bassDynamics(pianoStrokes(sorted))];
  slots.forEach((s, k) => {
    const keys = lines[k].flat();
    // The key that speaks for the line: the loudest, and among equally loud ones
    // the nearest, so a quicker neighbour does not pull the note off its beat.
    let top = 0;
    for (const e of keys) top = Math.max(top, e.velocity ?? 0);
    const off = (e: SourceEvent) => Math.abs(e.onset - lag - s.t);
    let loudest = keys[0];
    let best = Infinity;
    for (const e of keys) {
      if ((e.velocity ?? 0) < top * NEARLY_AS_LOUD || off(e) >= best) continue;
      loudest = e;
      best = off(e);
    }
    // Struck together: the loudest key's roll, and anything landing with it.
    const roll = lines[k].find((r) => r.includes(loudest)) ?? [];
    const together = keys.filter((e) => roll.includes(e) || Math.abs(e.onset - loudest.onset) <= ROLL_SEC);
    const pitches = together.flatMap((e) => (e.pitch === undefined ? [] : [e.pitch]));
    // The stroke's mark: a stroke starts at most STROKE_SEC before any of its keys.
    const mark =
      loudest && marks.find(([m]) => loudest.onset - m.onset >= 0 && loudest.onset - m.onset <= STROKE_SEC)?.[1];
    // A key struck well after its line is heard on the next one.
    const after = together.length && together[0].onset > s.t + LATE_SEC ? (slots[k + 1]?.level ?? 0) : 0;
    const audible = s.t >= 0 && Math.max(s.level, after) > gate * 0.5;
    const ghost = mark === 'ghost' && (!s.on || k % 2 === 1);
    s.on = pitches.length > 0 && audible && !ghost;
    // Off too when it is not a note, so a repeated bar cannot vote one in.
    s.heard = s.backed = s.on;
    s.accent = s.on && mark === 'accent';
    s.root = s.on ? melodyNote(pitches) : -1;
    s.struck = s.on ? Math.min(...together.map((e) => e.onset)) : undefined;
    s.keys = s.on ? noteCount(pitches) : 0;
    s.hands = s.on && twoHands(pitches);
    s.full = s.on && isFullHit(pitches);
    // Both models heard a key of this stroke: it outlasts an unsure one when thinning.
    s.confirmed = s.on && keys.some((e) => (e.agree ?? 0) >= 2);
    // A single note is held as long as its melody key; a chord only while the
    // bottom key is down too.
    s.keySec = s.on ? keyDown(keys, s.root) : 0;
    s.low = s.on ? Math.min(...pitches) : -1;
    s.lowSec = s.on ? keyDown(keys, s.low) : 0;
    s.chordSec = s.on ? Math.min(s.keySec, s.lowSec) : 0;
    const shape = s.on ? shapeOfKeys(pitches) : { chord: false, dyad: false };
    s.chord = shape.chord;
    s.dyad = shape.dyad;
  });
  dropStrays(slots);
}

/**
 * Two keys too close to tap, one of them far from any line: no thumb could play
 * both and the grid cannot show the stray one where it sounds, so it is left out.
 */
function dropStrays(slots: Slot[]): void {
  const off = (s: Slot) => Math.abs(s.struck! - s.t);
  let prev: Slot | undefined;
  for (const s of slots) {
    if (!s.on) continue;
    if (prev && s.struck! - prev.struck! < STRAY_GAP_SEC) {
      const stray = off(s) > off(prev) ? s : prev;
      if (off(stray) > MAX_STRUCK_SHIFT_SEC) {
        stray.on = stray.heard = stray.backed = false;
        if (stray === s) continue;
      }
    }
    prev = s;
  }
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
 *   - a two-note chord only on the bar line, the half bar, or an accented beat
 *     (or when both hands hit it hard);
 *   - inside a fast run or opening one, only both hands landing on a beat;
 *   - a run may land on a chord, on the beat or with an accent;
 *   - no chord chugging: an off-beat chord right beside another one is a single.
 * Closeness is measured in time (whole 16ths), so triplets and swung 8ths are
 * not mistaken for 16ths, and every bar thins the same way.
 */
export function decidePianoChords(hits: Slot[], phase: number, patterns?: PatternBars): void {
  const step = sixteenthSec(hits);
  const where = hits.map((h) => inBar(h.i, phase, patterns));
  const apart = (j: number, k: number) => Math.abs(hits[j].i - hits[k].i) * step;
  const fast = (j: number, k: number) => Boolean(hits[j] && hits[k]) && apart(j, k) < PIANO_LIMITS.fastGap;
  const allowed = hits.map((h, k) => {
    if (!h.chord) return false;
    const { at, length } = where[k];
    const beat = at % 4 === 0;
    const strong = at === 0 || (length >= 16 && at === length / 2) || (beat && Boolean(h.accent));
    // Both hands full is a hit, even when it is only two different notes.
    const full = Boolean(h.full) || (Boolean(h.hands) && Boolean(h.accent));
    if (h.dyad && !strong && !full) return false;
    const into = fast(k - 1, k);
    const onwards = fast(k, k + 1);
    const inRun = onwards && (into || fast(k + 1, k + 2));
    if (inRun) return beat && Boolean(h.hands);
    return !into || beat || Boolean(h.accent);
  });
  // Judged on `allowed`, so a chord already ruled out cannot cost its neighbour.
  hits.forEach((h, k) => {
    const beside = (j: number) => allowed[j] && apart(j, k) < CHORD_PUMP_SEC;
    h.chord = allowed[k] && (where[k].at % 4 === 0 || !(beside(k - 1) || beside(k + 1)));
  });
}

/* -------------------------------- sustains -------------------------------- */

export interface SustainContext {
  laneCount: number;
  phase: number;
  patterns?: PatternBars;
  /** Seconds per beat around a note. */
  period: (h: Slot) => number;
  /** How long the stem is still heard after note `k`, up to the next note (s). */
  ring: (k: number) => number;
}

/** A sustain ends on a 16th line: the nearest one that still leaves room to let go. */
function onSixteenth(len: number, room: number, period: number): number {
  const step = period / 4;
  let n = Math.round(len / step);
  while (n > 0 && n * step > room + 1e-4) n--;
  return n * step >= period * HOLD_MIN_BEATS - 1e-4 ? n * step : 0;
}

/** Ordinary sustains: one note or chord held, and let go before the next. */
function plainHolds(hits: readonly Slot[], lanes: readonly number[][], ctx: SustainContext) {
  const rooms: number[] = [];
  const lens = hits.map((h, k) => {
    const period = ctx.period(h);
    const gap = (hits[k + 1]?.t ?? h.t + 16 * period) - h.t;
    const chord = lanes[k].length > 1;
    const room = Math.min(gap - period * (chord ? RELEASE_BEATS.chord : RELEASE_BEATS.single), HOLD_MAX_BEATS * period);
    rooms.push(room);
    const len = pianoHold((chord ? h.chordSec : h.keySec) ?? 0, ctx.ring(k), gap, period, chord);
    return len ? onSixteenth(len, room, period) : 0;
  });
  return { lens, rooms };
}

/**
 * A hand charter writes a repeated bar once and copies it. Transcribed key
 * releases wobble from bar to bar, so where most copies of a bar hold a note the
 * others hold it too, at the usual length. A clearly short key stays a tap, and
 * no copy is held more than a 16th past its own key's release.
 */
function alignRepeats(
  hits: readonly Slot[],
  lanes: readonly number[][],
  lens: number[],
  rooms: readonly number[],
  ctx: SustainContext,
): void {
  const bars: Array<Array<{ k: number; at: number }>> = [];
  let start = NaN;
  hits.forEach((h, k) => {
    const { at } = inBar(h.i, ctx.phase, ctx.patterns);
    if (h.i - at !== start) bars.push([]);
    start = h.i - at;
    bars[bars.length - 1].push({ k, at });
  });
  const groups = new Map<string, typeof bars>();
  for (const bar of bars) {
    const key = bar.map(({ k, at }) => `${at}:${lanes[k].join('')}`).join(' ');
    groups.set(key, [...(groups.get(key) ?? []), bar]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (let n = 0; n < group[0].length; n++) {
      const copies = group.map((bar) => bar[n].k);
      const held = copies.map((k) => lens[k]).filter((len) => len > 0).sort((a, b) => a - b);
      if (held.length * 2 < copies.length) continue;
      const usual = held[(held.length - 1) >> 1];
      for (const k of copies) {
        const period = ctx.period(hits[k]);
        const down = (lanes[k].length > 1 ? hits[k].chordSec : hits[k].keySec) ?? 0;
        const near = lens[k] ? Math.abs(lens[k] - usual) <= period / 2 : down >= period * HOLD_MIN_BEATS;
        // A copy may even out the release, never hold on past this bar's own key.
        const room = Math.min(rooms[k], down + period / 4);
        if (near) lens[k] = onSixteenth(Math.min(usual, room), room, period) || lens[k];
      }
    }
  }
}

interface Under {
  len: number;
  /** Index of the last note tapped while holding. */
  last: number;
  /** The held key. */
  pitch: number;
  /** The moving part is above the held key (1) or below it (-1). */
  side: 1 | -1;
}

/**
 * Can note `k` be held down while the other thumb plays what follows? Only when
 * one key stays down for two beats or more and everything struck meanwhile is
 * clearly the other hand: all above it, or all below, no faster than a thumb
 * can tap alone. The sustain stops short of the first note that is not.
 */
function holdUnder(hits: readonly Slot[], k: number, ctx: SustainContext): Under | null {
  const h = hits[k];
  const period = ctx.period(h);
  const { at, length } = inBar(h.i, ctx.phase, ctx.patterns);
  const barRoom = ((length - at) / 4 - RELEASE_BEATS.single) * period;
  const limit = barRoom >= UNDER_MIN_BEATS * period ? barRoom : UNDER_OVER_BAR_BEATS * period;
  const keys = [{ pitch: h.root, sec: h.keySec ?? 0 }];
  if ((h.low ?? -1) >= 0 && h.low !== h.root) keys.push({ pitch: h.low!, sec: h.lowSec ?? 0 });

  let best: Under | null = null;
  for (const { pitch, sec } of keys) {
    if (pitch < 0 || sec < period * UNDER_KEY_BEATS) continue;
    let len = Math.min(sec, limit, HOLD_MAX_BEATS * period);
    let side: 1 | -1 | 0 = 0;
    let prev = h.t;
    let j = k + 1;
    for (; j < hits.length; j++) {
      const n = hits[j];
      const release = period * (n.chord ? RELEASE_BEATS.chord : RELEASE_BEATS.single);
      if (n.t >= h.t + len + release - 1e-4) break;
      const low = (n.low ?? -1) >= 0 ? n.low! : n.root;
      const at = n.root < 0 ? 0 : low - pitch >= HAND_SPLIT ? 1 : pitch - n.root >= HAND_SPLIT ? -1 : 0;
      const fits = at !== 0 && (!side || at === side) && n.t - prev >= UNDER_GAP_SEC - 1e-3 &&
        n.t <= h.t + len - UNDER_END_SEC;
      if (!fits) {
        len = n.t - h.t - release;
        break;
      }
      side = at;
      prev = n.t;
    }
    const step = period / 4;
    const down = (sec: number) => Math.floor(sec / step + 0.05) * step;
    let snapped = down(len);
    // A note too close to the release is not tapped under it: let go before it.
    let last = j - 1;
    while (last > k && hits[last].t > h.t + snapped - UNDER_END_SEC) {
      const n = hits[last--];
      snapped = down(n.t - h.t - period * (n.chord ? RELEASE_BEATS.chord : RELEASE_BEATS.single));
    }
    // Both hands struck, one let go at once and the other stayed down: hold that
    // one and tap the other, even if nothing else is played meanwhile.
    const other = keys.find((key) => key.pitch !== pitch);
    const split = Boolean(h.hands) && other !== undefined && other.sec < period * HOLD_MIN_BEATS;
    if (split && !side) side = pitch === h.low ? 1 : -1;
    if (!side || (last === k && !split) || snapped < period * UNDER_MIN_BEATS - 1e-4) continue;
    if (!best || snapped > best.len) best = { len: snapped, last, pitch, side };
  }
  return best;
}

/**
 * Lanes and lengths of every piano note. A held key takes the outer lane on its
 * side and the moving part the two lanes furthest from it (a new key, the other
 * lane), so each thumb has its own half, also when the chart is viewed on the other lane
 * count. A chord struck with the held key becomes hold + tap, and a chord struck
 * while it is held becomes a single note: only one thumb is free.
 */
export function pianoSustains(hits: readonly Slot[], lanes: readonly number[][], ctx: SustainContext): Strike[] {
  const { lens, rooms } = plainHolds(hits, lanes, ctx);
  alignRepeats(hits, lanes, lens, rooms, ctx);
  const out: Strike[] = hits.map((h, k) => ({
    t: h.t,
    at: h.struck,
    lanes: lanes[k],
    len: lens[k],
    chord: lanes[k].length > 1,
  }));

  for (let k = 0; k < hits.length; k++) {
    const under = holdUnder(hits, k, ctx);
    if (!under) continue;
    const { len, last, pitch, side } = under;
    const top = ctx.laneCount - 1;
    const held = side > 0 ? 0 : top;
    const [left, right] = side > 0 ? [top - 1, top] : [0, 1];
    const h = hits[k];

    // The other key of a chord struck with the held one is the free thumb's first tap.
    // Two hands count even where the chord rules left only the top note.
    const other = out[k].chord || h.hands ? (pitch === h.root ? h.low! : h.root) : -1;
    const moving = hits.slice(k + 1, last + 1).map((n) => n.root);
    const sorted = [...moving, ...(other >= 0 ? [other] : [])].sort((a, b) => a - b);
    let prev = -1;
    let lane = left;
    const next = (p: number) => {
      // Two lanes only: the first key is placed by height, then every change of
      // key changes lane, so a climbing line never piles up on one.
      if (prev < 0) lane = p > sorted[(sorted.length - 1) >> 1] ? right : left;
      else if (p !== prev) lane = lane === left ? right : left;
      prev = p;
      return lane;
    };

    const tap = other >= 0 ? next(other) : undefined;
    out[k] = {
      t: h.t,
      at: h.struck,
      lanes: tap === undefined ? [held] : [held, tap].sort((a, b) => a - b),
      len,
      chord: false,
      over: last - k,
      ...(tap === undefined ? {} : { tap: [tap] }),
    };
    moving.forEach((p, n) => {
      const j = k + 1 + n;
      out[j] = { t: hits[j].t, at: hits[j].struck, lanes: [next(p)], len: 0, chord: false };
    });
    k = last;
  }
  return out;
}
