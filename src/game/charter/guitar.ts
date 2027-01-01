/**
 * What a hand charter does for guitar, using what the transcription knows:
 *   - a stroke is a chord only when a chord is actually played there, and the
 *     same chord is charted the same way all song;
 *   - hammer-ons and pull-offs, which barely make a sound, are still notes.
 *
 * Lanes are hand positions and speed limits are two-thumb limits; both are
 * shared with bass (`bass.ts`).
 */
import type { PatternBars, SourceEvent, Strike } from './common';
import type { Slot } from './pitched';

/**
 * Chord shapes, lowest chord first, one finger on each half of the highway: a
 * two-note chord is two separate touches, so each thumb must get one of them.
 * Entry `i` on 4 lanes is the same chord as entry `i` on 5 (`laneLayout.ts`).
 */
export const CHORD_SHAPES: Readonly<Record<4 | 5, ReadonlyArray<readonly [number, number]>>> = {
  4: [[0, 2], [1, 2], [0, 3], [1, 3]],
  5: [[0, 2], [1, 3], [0, 4], [2, 4]],
};
/* ------------------------------- full chords ------------------------------- */

/**
 * A full chord (three different notes, not a power chord) is struck with three
 * notes where it matters: the first stroke of a bar and accents. Two of them are
 * joined into a bar for one thumb and the third is the other thumb's, so the
 * joined two sit side by side and the third stands a lane apart. The closer
 * interval is the pair: it is one hand shape (`lowPair` = the bottom two).
 */
export function tripleShape(shape: readonly [number, number], lowPair: boolean, laneCount: number): number[] {
  if (laneCount < 5) return lowPair ? [0, 1, 3] : [0, 2, 3];
  if (shape[0] === 0) return lowPair ? [0, 1, 3] : [0, 2, 3];
  return lowPair ? [1, 2, 4] : [1, 3, 4];
}

/** Share of a root's chord strokes that must have three different notes. */
const FULL_SHARE = 0.5;

/**
 * Which roots are full chords, and which two of their voices belong together.
 * Judged over all of a root's strokes, so one dropped string changes nothing.
 */
export function fullChords(
  strokes: ReadonlyArray<{ root: number; pitches?: readonly number[] }>,
): Map<number, { lowPair: boolean }> {
  const votes = new Map<number, { all: number; full: number; low: number }>();
  for (const s of strokes) {
    if (s.root < 0 || !s.pitches?.length) continue;
    const v = votes.get(s.root) ?? { all: 0, full: 0, low: 0 };
    // The lowest sounding of each different note; octaves and twelfths add nothing.
    const voices: number[] = [];
    for (const p of [...s.pitches].sort((a, b) => a - b)) {
      if (!voices.some((q) => q % 12 === p % 12)) voices.push(p);
    }
    // A chugged root on its own says nothing about how the chord is voiced.
    if (voices.length < 2) continue;
    votes.set(s.root, v);
    v.all++;
    if (voices.length < 3) continue;
    v.full++;
    if (voices[1] - voices[0] <= voices[2] - voices[1]) v.low++;
  }
  return new Map(
    [...votes]
      .filter(([, v]) => v.full / v.all >= FULL_SHARE)
      .map(([root, v]) => [root, { lowPair: v.low * 2 >= v.full }]),
  );
}

/** The wide shape, used only when a song needs a fourth one. */
const WIDE_SHAPE = 2;

/**
 * One shape per chord (by pitch class), for the whole song.
 *   - The four most played chords each get their own shape, ordered by how high
 *     they are actually played (so a drop-D chord sits left of G, not right).
 *   - Any further chord shares a shape, preferably with one it is never played
 *     next to, so a chord change still looks like a change.
 * `strokes` are the chords in the order they are struck.
 */
export function chordShapeMap(
  strokes: ReadonlyArray<{ root: number }>,
  laneCount: number,
): Map<number, readonly [number, number]> {
  const all = CHORD_SHAPES[laneCount >= 5 ? 5 : 4];
  const classes = strokes.filter((s) => s.root >= 0).map((s) => s.root % 12);
  const pitches = new Map<number, number[]>();
  for (const s of strokes) {
    if (s.root < 0) continue;
    const list = pitches.get(s.root % 12) ?? [];
    list.push(s.root);
    pitches.set(s.root % 12, list);
  }
  const height = new Map([...pitches].map(([pc, p]) => [pc, p.sort((a, b) => a - b)[(p.length - 1) >> 1]]));
  const byUse = [...pitches.keys()].sort((a, b) => pitches.get(b)!.length - pitches.get(a)!.length);
  const main = byUse.slice(0, all.length).sort((a, b) => height.get(a)! - height.get(b)!);
  const shapes = main.length < all.length ? all.filter((_, i) => i !== WIDE_SHAPE) : all;
  const map = new Map(main.map((pc, i) => [pc, shapes[i]]));

  for (const pc of byUse.slice(all.length)) {
    const meets = (other: number) =>
      classes.filter((c, i) => i > 0 && ((c === pc && classes[i - 1] === other) || (c === other && classes[i - 1] === pc))).length;
    let best = main[0];
    let bestCost = Infinity;
    for (const m of main) {
      const sharing = [...map].filter(([, shape]) => shape === map.get(m)).map(([c]) => c);
      // Never-adjacent first, then the closest pitch.
      const cost = sharing.reduce((n, c) => n + meets(c), 0) * 1000 + Math.abs(height.get(m)! - height.get(pc)!);
      if (cost < bestCost) {
        best = m;
        bestCost = cost;
      }
    }
    map.set(pc, map.get(best)!);
  }
  return map;
}

/** What the transcription heard struck at one moment. */
export type Voicing = 'chord' | 'single';

/** Onsets this close to the nearest one belong to the same stroke (s). */
export const STROKE_SEC = 0.035;
/** Furthest a transcribed onset may sit from its grid line (s). */
const REACH_SEC = 0.07;
/** A lone octave or twelfth over a note is as often an overtone as a string. */
const OVERTONES = [12, 19, 24];

/**
 * The notes of the one stroke nearest `t`. A wide window would merge
 * neighbouring 16ths of a fast run and read them as a chord.
 */
export function strokeAt(events: readonly SourceEvent[], t: number): SourceEvent[] {
  let nearest = Infinity;
  let at = 0;
  for (const e of events) {
    const off = Math.abs(e.onset - t);
    if (off < nearest) {
      nearest = off;
      at = e.onset;
    }
  }
  if (nearest > REACH_SEC) return [];
  return events.filter((e) => Math.abs(e.onset - at) <= STROKE_SEC);
}

/** Undefined when the pitches cannot say (nothing there, or only an overtone). */
export function voicingOf(pitches: readonly number[]): Voicing | undefined {
  if (!pitches.length) return undefined;
  const low = Math.min(...pitches);
  const above = pitches.map((p) => p - low).filter((d) => d > 0);
  if (above.some((d) => d >= 3 && !OVERTONES.includes(d))) return 'chord';
  return above.some((d) => OVERTONES.includes(d)) ? undefined : 'single';
}

/** Share of a root's strokes heard as chords for one stroke to be a chord too. */
const CHORD_WITH_OWN_NOTES = 0.2;
const CHORD_AGAINST_ONE_NOTE = 0.65;
const CHORD_UNHEARD = 0.5;

/** A beat this long after its pickup still takes a chord (s). */
const PICKUP_ROOM_SEC = 0.16;

/**
 * Chord or single for every stroke, from the transcription. A transcriber can
 * drop a string or invent one, so each root's strokes are also judged together.
 * `fallback` decides where the transcription never says anything about a root.
 */
export function decideVoicedChords(hits: Slot[], fallback: (hit: Slot, k: number) => boolean): void {
  const votes = new Map<number, { chord: number; all: number }>();
  for (const [k, h] of hits.entries()) {
    if (h.root < 0 || !h.voicing) continue;
    // A single note inside a 16th run says nothing about how a stab on the same
    // root is voiced: counting it let a busy solo turn real chords into one note.
    if (h.voicing === 'single' && (hits[k - 1]?.i === h.i - 1 || hits[k + 1]?.i === h.i + 1)) continue;
    const v = votes.get(h.root) ?? { chord: 0, all: 0 };
    v.all++;
    if (h.voicing === 'chord') v.chord++;
    votes.set(h.root, v);
  }
  // Read every fallback before changing a flag: it looks at the old ones.
  const guess = hits.map((h, k) => fallback(h, k));
  hits.forEach((h, k) => {
    // Chords are stabs and strums, never part of a 16th run: not inside one,
    // and not opening one (both thumbs would have to lift and run at once).
    const opensRun = hits[k + 1]?.i === h.i + 1 && hits[k + 2]?.i === h.i + 2;
    // A chord on a beat keeps both notes after a pickup when there is time to
    // bring the second thumb in (a slow 16th, or an 8th above 170 BPM).
    const room = k === 0 || h.i - hits[k - 1].i > 1 || (h.i % 4 === 0 && h.t - hits[k - 1].t >= PICKUP_ROOM_SEC);
    const spaced = room && !opensRun;
    const v = votes.get(h.root);
    if (!spaced || h.root < 0 || h.byEar) h.chord = false;
    else if (!v) h.chord = guess[k];
    else {
      const need =
        h.voicing === 'chord' ? CHORD_WITH_OWN_NOTES : h.voicing === 'single' ? CHORD_AGAINST_ONE_NOTE : CHORD_UNHEARD;
      h.chord = v.chord / v.all >= need;
    }
  });
}

/** Furthest a fretting hand slurs without picking again (semitones). */
const SLUR_SEMITONES = 5;

/**
 * A hammer-on or pull-off. It makes almost no attack, so the transcription is
 * the witness, and only for what a fretting hand can do: one note, flowing
 * straight out of one other note, a few frets away. Overtone ghosts (an octave
 * or more up, over a ringing string) do not qualify. `sorted` is in onset order.
 */
export function isLegato(sorted: readonly SourceEvent[], t: number, reach: number): boolean {
  const stroke = strokeAt(sorted, t).filter((e) => Math.abs(e.onset - t) <= reach);
  if (stroke.length !== 1) return false;
  const e = stroke[0];
  const prev = sorted[sorted.indexOf(e) - 1];
  if (!prev || e.pitch === undefined || prev.pitch === undefined) return false;
  const step = Math.abs(e.pitch - prev.pitch);
  if (step === 0 || step > SLUR_SEMITONES) return false;
  // Out of a chord is not a slur.
  if (strokeAt(sorted, prev.onset).length !== 1) return false;
  const end = prev.offset ?? prev.onset;
  return end >= e.onset - 0.05 && end <= e.onset + 0.08 && (e.offset ?? e.onset) - e.onset >= 0.08;
}

/* ------------------------------ struck again ------------------------------- */

/** A weak attack, as a share of the usual one, is enough beside a written note. */
export const WEAK_ATTACK = 0.25;
/** Silence on a string this long means the next note on it was struck anew (s). */
const LET_GO_SEC = 0.03;
/** Closer than this to the stroke before, a new pitch is the same strum (s). */
const STRUM_SEC = 0.08;

/**
 * Was the stroke at `t` struck, although its attack was too weak to be picked
 * out of the audio? A re-picked string over a ringing, distorted one often
 * shows almost nothing, and a riff on one note is made of exactly those. The
 * transcription is believed when something backs it up:
 *   - the audio has at least a weak attack there (`evidence`), or both
 *     transcribers heard it;
 *   - the pitch moved (and is not an overtone over a ringing string);
 *   - the same pitch had stopped sounding before it.
 * What is left out is a joined piece of the same pitch with no attack at all:
 * that is one note ringing, reported twice. `sorted` is in onset order.
 */
export function isStruck(sorted: readonly SourceEvent[], t: number, reach: number, evidence: boolean): boolean {
  const stroke = strokeAt(sorted, t);
  if (!stroke.length || Math.abs(stroke[0].onset - t) > reach) return false;
  if (evidence || stroke.some((e) => (e.agree ?? 0) >= 2)) return true;
  const first = sorted.indexOf(stroke[0]);
  if (first <= 0) return true;
  const before = strokeAt(sorted.slice(0, first), sorted[first - 1].onset);
  return stroke.some((e) => {
    const same = before.find((p) => p.pitch === e.pitch);
    if (same) return e.onset - (same.offset ?? same.onset) >= LET_GO_SEC;
    if (e.pitch === undefined || e.onset - before[0].onset < STRUM_SEC) return false;
    return !before.some(
      (p) => p.pitch !== undefined && OVERTONES.includes(e.pitch! - p.pitch) && (p.offset ?? p.onset) > e.onset + 0.05,
    );
  });
}

/* ------------------------------ second witness ----------------------------- */

/**
 * A note the first transcriber missed, as the second one heard it
 * (`candidates.guitar`): its pitch and, for a stroke of several strings, whether
 * it was a chord. It never adds a note: the audio decides what is struck.
 * Undefined when the second model wrote nothing there either. `witness` is in
 * onset order.
 */
export function witnessedStroke(
  witness: readonly SourceEvent[],
  t: number,
): { root: number; voicing: Voicing | undefined; classes: number[] } | undefined {
  const pitches = strokeAt(witness, t).flatMap((e) => (e.pitch === undefined ? [] : [e.pitch]));
  if (!pitches.length) return undefined;
  return { root: Math.min(...pitches), voicing: voicingOf(pitches), classes: pitches.map((p) => p % 12) };
}

/* ------------------------------ quiet passages ----------------------------- */

/**
 * A clean verse sits far under a distorted chorus. A note the transcription
 * wrote down stays a note down to this share of the part's loud level (-20 dB);
 * separation bleed is quieter still. Without a written note the usual gate
 * applies.
 */
export const QUIET_GATE = 0.1;

/* --------------------------------- sustains -------------------------------- */

/**
 * The shortest sustain worth a held thumb (s). Shorter tails are the stubs hand
 * charters trim back to taps: at 100 BPM and above, a quarter note is a tap.
 */
export const MIN_SUSTAIN_SEC = 0.44;
/** ...and never less than this many beats. */
const MIN_SUSTAIN_BEATS = 0.65;
/** Room between a release and the next note: a 16th, and never under this (s). */
export const RELEASE_SEC = 0.12;
/** The same thumb, or both thumbs, have to come up and land again (s). */
export const BUSY_RELEASE_SEC = 0.18;
/** A written note this long (beats) is held for as long as it is still heard. */
const WRITTEN_BEATS = 0.9;
/** How faint a written note may fade and still be held (share of its attack). */
export const WRITTEN_RING_FLOOR = 0.1;
/** A ring this much of the way to the next note fills the gap. */
const FILLS_GAP = 0.85;
/** No need to hear more than this (beats) before calling a gap filled. */
const FILLS_BEATS = 6;
const MAX_SUSTAIN_BEATS = 11;
/** Notes moved onto their attacks may shave this off a sustain (s). */
const PLACE_SLACK_SEC = 0.06;

/** Release room before the next strike: more when a thumb has to land again. */
export function releaseRoom(lanes: readonly number[], next: readonly number[] | undefined, period: number): number {
  const busy = lanes.length > 1 || (next !== undefined && (next.length > 1 || next.includes(lanes[0])));
  return Math.max(period * 0.25, busy ? BUSY_RELEASE_SEC : RELEASE_SEC);
}

export interface SustainContext {
  /** 16th-note grid line times. */
  lines: readonly number[];
  /** Seconds per beat where hit `k` sits. */
  period: (k: number) => number;
  /** Seconds hit `k` is heard, up to `gap`, before fading under `floor` of its attack. */
  ring: (k: number, gap: number, floor?: number) => number;
  /** Longest transcribed note starting on hit `k` (s), 0 when none. */
  written: (k: number) => number;
  /** Guitar: how long the chord on hit `k` is written: its lowest note, and its shortest (s). */
  chordRing?: (k: number) => { low: number; all: number };
  /** Guitar: is a note struck earlier written ringing at least `sec` past hit `k`? */
  carriedOver?: (k: number, sec: number) => boolean;
  /** Smallest gap to the next note that may hold at all (beats). */
  holdGapBeats: number;
  /** Lanes of the whole grid's bars, for "repeats are sustained alike". */
  phase: number;
  patterns?: PatternBars;
}

/**
 * Hold lengths, the way a hand charter drags a tail:
 *   - two witnesses: the stem is heard ringing into the next note, or a written
 *     long note is still audible (a fading whole note is still a whole note);
 *   - it ends on a 16th line and leaves the thumbs time to move;
 *   - no stubs;
 *   - the same bar is held the same way each time it comes round.
 */
export function guitarSustains(hits: readonly Slot[], lanes: number[][], ctx: SustainContext & { laneCount: number }): Strike[] {
  const plan = hits.map((s, k) => {
    const period = ctx.period(k);
    const next = hits[k + 1]?.t ?? s.t + 16 * period;
    const gap = next - s.t;
    const min = Math.max(MIN_SUSTAIN_BEATS * period, MIN_SUSTAIN_SEC);
    const room = Math.min(gap - releaseRoom(lanes[k], lanes[k + 1], period), MAX_SUSTAIN_BEATS * period);
    let len = 0;
    /** Seconds the note is heard at all, for lending a repeat's sustain. */
    let heard = 0;
    const written = ctx.written(k);
    // A short written note under an older one still ringing: what is heard
    // belongs to the older note, so this one is a tap.
    const borrowed = written > 0 && written < min && Boolean(ctx.carriedOver?.(k, min));
    if (!borrowed && gap >= period * ctx.holdGapBeats && room >= min - 0.005) {
      const ring = ctx.ring(k, gap);
      if (ring >= Math.min(gap * FILLS_GAP, period * FILLS_BEATS)) len = ring;
      heard = ring;
      if (written >= period * WRITTEN_BEATS) {
        heard = Math.min(written, ctx.ring(k, gap, WRITTEN_RING_FLOOR));
        len = Math.max(len, heard);
      }
      len = Math.min(len, room);
      if (len < min - 0.005) len = 0;
    }
    return { len: len ? onLine(ctx.lines, s, len, room) : 0, heard, room, min };
  });

  alikeInRepeats(hits, lanes, plan, ctx);
  const { over, held } = holdUnder(hits, lanes, plan, ctx);

  return hits.map((s, k) => ({
    t: s.t, lanes: lanes[k], len: plan[k].len, chord: lanes[k].length > 1,
    ...(over[k] ? { over: over[k] } : {}),
    // A chord held under others: one of its notes is held, the rest are tapped.
    ...(over[k] && lanes[k].length > 1 ? { tap: lanes[k].filter((l) => l !== held[k]) } : {}),
  }));
}

/* ------------------------------- held under -------------------------------- */

/** One thumb alone plays the notes over a held one: no closer than this (s). */
export const ONE_THUMB_SEC = 0.17;
/** A note held under others is at least this long, in beats and in seconds. */
const UNDER_BEATS = 1.5;
const UNDER_SEC = 0.8;

/**
 * A note written ringing on while others are played (a pedal tone, an open
 * string under a melody) stays held: one thumb keeps it down and the other
 * plays what comes over it. Chords there are joined into one bar by the
 * two-thumb pass, and that bar may lie over the held lane. A chord whose lowest
 * note rings on is struck as a chord, with only that note held. The hold ends
 * before anything one thumb could not do: a single note in its lane, its own
 * pitch struck again, or two strikes too close together. Where single notes
 * above would cover its lane, a held single note takes the nearest lane they
 * leave free; a chord keeps its shape, and may hold its other note instead when
 * the whole chord rings. Returns how many strikes each hold runs under, and
 * the lane it is held on.
 */
function holdUnder(
  hits: readonly Slot[],
  lanes: number[][],
  plan: Planned[],
  ctx: SustainContext & { laneCount: number },
): { over: number[]; held: number[] } {
  const over = hits.map(() => 0);
  const held = lanes.map((l) => l[0]);
  for (let k = 0; k + 1 < hits.length; k++) {
    const s = hits[k];
    const chord = lanes[k].length > 1;
    const period = ctx.period(k);
    const ring = chord ? ctx.chordRing?.(k) : undefined;
    const written = chord ? (ring?.low ?? 0) : ctx.written(k);
    // It has to ring at least a beat past the next note, not just overlap it.
    const needed = Math.max(UNDER_BEATS * period, hits[k + 1].t - s.t + period);
    if (written < needed) continue;
    const full = Math.min(written, MAX_SUSTAIN_BEATS * period);
    if (ctx.ring(k, full, WRITTEN_RING_FLOOR) < full * 0.75) continue;

    /** How long lane `lane` can stay down before one thumb could not cope. */
    const lasts = (lane: number): number => {
      for (let j = k + 1; j < hits.length && hits[j].t < s.t + full + BUSY_RELEASE_SEC; j++) {
        const blocked =
          // A chord bar is reached from its other end; a single note is not.
          lanes[j].every((l) => l === lane) || hits[j].root === s.root ||
          (j > k + 1 && hits[j].t - hits[j - 1].t < ONE_THUMB_SEC) ||
          // Too close to its end to be clearly over it or after it.
          hits[j].t > s.t + full - RELEASE_SEC;
        if (blocked) return Math.min(full, hits[j].t - s.t - BUSY_RELEASE_SEC);
      }
      return full;
    };
    const own = lanes[k][0];
    let lane = own;
    let len = lasts(own);
    /** Chords that would sit on top of the sustain in `lane`: playable, but busier to read. */
    const covers = (lane: number, until: number) =>
      hits.filter((h, j) => j > k && h.t < s.t + until && lanes[j].includes(lane)).length;
    // A chord keeps its shape, so it can only hold another of its own lanes.
    const nearest = Array.from({ length: ctx.laneCount - 1 }, (_, d) => [own - d - 1, own + d + 1]).flat();
    const others = !chord ? nearest : (ring?.all ?? 0) >= needed ? lanes[k].slice(1) : [];
    for (const l of others) {
      if (l < 0 || l >= ctx.laneCount) continue;
      const longer = lasts(l) > len + 0.005;
      const clearer = lasts(l) > len - 0.005 && covers(l, len) < covers(lane, len);
      if (!longer && !clearer) continue;
      lane = l;
      len = lasts(l);
    }
    if (len < Math.max(UNDER_BEATS * period, UNDER_SEC)) continue;
    let n = 0;
    while (k + 1 + n < hits.length && hits[k + 1 + n].t < s.t + len) n++;
    if (!n) continue;
    if (!chord) lanes[k] = [lane];
    held[k] = lane;
    plan[k].len = onLine(ctx.lines, s, len, len);
    over[k] = n;
    // The free thumb taps: no second sustain under this one.
    for (let j = k + 1; j <= k + n; j++) plan[j].len = 0;
    k += n;
  }
  return { over, held };
}

/** The sustain ends on the 16th line nearest its release, inside `room`. */
export function onLine(lines: readonly number[], s: Slot, len: number, room: number): number {
  let j = s.i;
  while (j + 1 < lines.length && lines[j + 1] - s.t <= Math.min(room, len + (lines[j + 1] - lines[j]) * 0.5) + 0.005) j++;
  const snapped = lines[j] - s.t;
  // A line far short of the release would clip the note: keep the true length.
  return snapped >= len * 0.8 ? snapped : len;
}

export interface Planned {
  len: number;
  heard: number;
  room: number;
  min: number;
}

/**
 * Bars with the same positions and lanes hold the same notes when at least half
 * the copies do. A copy is only lent a sustain it can nearly be heard playing,
 * so a palm-muted verse of an open chorus riff stays taps.
 */
export function alikeInRepeats(
  hits: readonly Slot[],
  lanes: readonly number[][],
  plan: Planned[],
  { phase, patterns }: Pick<SustainContext, 'phase' | 'patterns'>,
): void {
  const length = patterns?.length ?? 16;
  const origin = patterns?.starts[0] ?? phase * 4;
  const barOf = (i: number): [number, number] => {
    let b = patterns ? patterns.starts.length - 1 : -1;
    while (b >= 0 && patterns!.starts[b] > i) b--;
    const from = b < 0 ? origin : patterns!.starts[b];
    const n = Math.floor((i - from) / length);
    return [from + n * length, i - from - n * length];
  };
  const bars = new Map<number, number[]>();
  hits.forEach((h, k) => {
    const [bar] = barOf(h.i);
    const list = bars.get(bar);
    if (list) list.push(k);
    else bars.set(bar, [k]);
  });
  const same = new Map<string, number[][]>();
  for (const list of bars.values()) {
    const key = list.map((k) => `${barOf(hits[k].i)[1]}:${lanes[k].join('+')}`).join(' ');
    const group = same.get(key);
    if (group) group.push(list);
    else same.set(key, [list]);
  }
  for (const copies of same.values()) {
    if (copies.length < 2) continue;
    for (let n = 0; n < copies[0].length; n++) {
      const notes = copies.map((c) => plan[c[n]]);
      const held = notes.filter((p) => p.len > 0).map((p) => p.len).sort((a, b) => a - b);
      if (held.length * 2 < notes.length) continue;
      const usual = held[(held.length - 1) >> 1];
      for (const p of notes) {
        const len = Math.min(usual, p.room);
        if (len >= p.min - 0.005 && p.heard >= len * 0.75) p.len = len;
      }
    }
  }
}

/**
 * Run after the strikes have moved onto their attacks, which shifts them by a
 * few hundredths: the release room is restored, and a sustain that lost too
 * much of itself becomes a tap.
 */
export function guitarReleases(strikes: readonly Strike[], period: number): Strike[] {
  return strikes.map((s, k) => {
    if (s.len <= 0) return s;
    // A held-under note is released before the first note after the ones over it.
    const next = strikes[k + 1 + (s.over ?? 0)];
    const room = next ? next.t - s.t - releaseRoom(s.lanes, next.lanes, period) : s.len;
    const len = Math.min(s.len, room);
    return { ...s, len: len >= MIN_SUSTAIN_SEC - PLACE_SLACK_SEC ? len : 0 };
  });
}
