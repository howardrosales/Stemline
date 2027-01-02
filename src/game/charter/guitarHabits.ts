/**
 * Habits of a hand-made rhythm guitar chart, applied on top of what was heard.
 * All of them favour a part that reads the same every time over one more note:
 *   - a lone off-16th with little behind it is transcription jitter, not a note;
 *   - a strum and its re-strike are charted alike;
 *   - copies of a riff agree on which strokes are chords.
 * None adds or moves a note. They know nothing about any particular song.
 */
import type { Slot } from './pitched';

/**
 * The root of a struck chord, as a pitch: the note whose fifth is also in the
 * stroke, which is not always the lowest one written. A transcriber that drops
 * the bottom string leaves E-B-E as B-E, and it is still an E chord. With no
 * fifth to go by, or two to choose from, the lowest note names it.
 */
export function chordRoot(pitches: readonly number[], lowest: number): number {
  const classes = new Set(pitches.map((p) => p % 12));
  const roots = [...classes].filter((c) => classes.has((c + 7) % 12));
  if (!roots.length || roots.includes(lowest % 12)) return lowest;
  if (roots.length > 1) return lowest;
  return lowest - ((lowest - roots[0] + 120) % 12);
}

/** An off-16th this hard (share of a usual attack) is a note on its own evidence. */
const CLEAR_STRIKE = 0.75;
/** Share of a usual attack a strum needs to be read as the chord beside it. */
const RESTRIKE_ATTACK = 0.4;
/** A re-strike comes at most a beat after (or before) its strum (16th lines). */
const RESTRIKE_LINES = 4;

/** Inside a fast figure a note needs at least this share of a usual attack. */
const RUN_STRIKE = 0.5;

/**
 * A 16th between the 8ths that a charter would not write. It goes when:
 *   - no stroke was transcribed there and the pick is not clear;
 *   - it is a weak pick that only one model heard, even inside a run;
 *   - outside a run of three lines, it crowds a stroke on the next line that is
 *     at least as good a witness, or only one of two models heard it.
 * A clearly picked, written note is always kept, so real 16th riffs and solos
 * stay whole.
 */
export function dropStraySixteenths(
  slots: Slot[],
  share: (t: number) => number,
  /** A second transcription model checked this stem. */
  checked: boolean,
): void {
  const on = slots.map((s) => s.on);
  /** Length of the unbroken run of lines with a note through line `i`. */
  const run = (i: number): number => {
    let from = i;
    let to = i;
    while (on[from - 1]) from--;
    while (on[to + 1]) to++;
    return to - from + 1;
  };
  const drop: Slot[] = [];
  for (const [i, s] of slots.entries()) {
    if (!on[i] || s.i % 2 === 0 || s.legato) continue;
    const strength = share(s.t);
    if (strength >= CLEAR_STRIKE && s.written) continue;
    const doubtful = checked && !s.confirmed;
    const beside = [on[i - 1] && slots[i - 1], on[i + 1] && slots[i + 1]];
    // Two lines in a row: the 8th is where a charter puts the stroke.
    const crowds = beside.some((n) => n && (n.voicing === 'chord' || Boolean(n.confirmed) >= Boolean(s.confirmed)));
    if (
      (!s.written && strength < CLEAR_STRIKE) ||
      (doubtful && strength < RUN_STRIKE) ||
      (run(i) < 3 && strength < CLEAR_STRIKE && (crowds || doubtful))
    ) drop.push(s);
  }
  // Not "heard" or written either, so a repeated bar cannot vote it back.
  for (const s of drop) s.on = s.heard = s.written = false;
}

/** Is `k` inside or opening a 16th run, where no chord is charted? */
function inRun(hits: readonly Slot[], k: number): boolean {
  const i = hits[k].i;
  const before = hits[k - 1]?.i === i - 1;
  const after = hits[k + 1]?.i === i + 1;
  return before || (after && hits[k + 2]?.i === i + 2);
}

/** Every pitch heard in `s` belongs to the chord `c` (its strings, some dropped). */
function partOf(s: Slot, c: Slot): boolean {
  if (!s.classes?.length || !c.classes?.length || s.root < 0 || c.root < 0) return false;
  const chord = new Set(c.classes);
  chord.add(c.root % 12);
  // The fifth is the string a transcriber most often reports, or drops.
  chord.add((c.root + 7) % 12);
  return s.classes.every((p) => chord.has(p));
}

function voiceLike(s: Slot, c: Slot): void {
  s.chord = true;
  s.root = c.root;
  s.classes = c.classes;
  s.voicing = 'chord';
}

/**
 * A strum and its re-strike. One of the two is often transcribed with strings
 * missing; on the highway both must be the same two lanes. A stroke with a fair
 * pick, whose pitches all belong to the fuller chord beside it, is that chord.
 */
export function restrikesAlike(hits: Slot[], share: (t: number) => number): void {
  // Read from the strokes as decided, so one change never feeds the next.
  const before = hits.map((h) => ({ ...h }));
  const strings = (s: Slot) => new Set(s.classes).size;
  for (const [k, s] of hits.entries()) {
    const was = before[k];
    if (was.legato || (!was.chord && (inRun(hits, k) || (share(was.t) < RESTRIKE_ATTACK && !was.confirmed)))) continue;
    // The stroke it follows first, then the one it leads into.
    const chord = [k - 1, k + 1]
      .map((j) => before[j])
      .find((c) => {
        if (!c?.chord || !partOf(was, c) || c.root % 12 === was.root % 12 && was.chord) return false;
        const apart = Math.abs(c.i - was.i);
        // Two chords trade names only as a quick pair, and only toward the fuller one.
        if (was.chord) return apart <= 2 && strings(c) > strings(was);
        if (was.voicing === 'chord' || strings(was) > 1) return apart <= RESTRIKE_LINES;
        // One pitch alone is a strum only with its bottom string dropped: it
        // sits above the chord's root, an 8th away at most. The root itself is
        // a chug, and stays one note.
        return apart <= 2 && was.root > c.root;
      });
    if (chord) voiceLike(s, chord);
  }
}

/**
 * Copies of a riff agree on chord or single. `copies` holds, for one place in a
 * repeated bar, that line in every copy. Copies on another root are a variation
 * and are left alone.
 */
export function copiesAlike(copies: ReadonlyArray<readonly Slot[]>, hits: readonly Slot[]): void {
  const index = new Map(hits.map((h, k) => [h, k]));
  for (const members of copies) {
    const byRoot = new Map<number, Slot[]>();
    for (const m of members) {
      if (!index.has(m) || m.root < 0) continue;
      const list = byRoot.get(m.root % 12) ?? [];
      list.push(m);
      byRoot.set(m.root % 12, list);
    }
    for (const list of byRoot.values()) {
      const chords = list.filter((m) => m.chord);
      if (!chords.length || chords.length === list.length) continue;
      if (chords.length * 2 >= list.length) {
        for (const m of list) if (!m.chord && !inRun(hits, index.get(m)!)) voiceLike(m, chords[0]);
      } else {
        for (const m of chords) m.chord = false;
      }
    }
  }
}

/** A lone note is clear of its neighbours by a beat, or sits between chords (16th lines). */
const ALONE_LINES = 4;
/** A chord struck less than this share of the time says nothing about lanes. */
const LANDMARK_SHARE = 0.08;

/**
 * A single note among chords has one place all song, between the chords by
 * pitch: on the lower lane of its own chord, or of the next chord up. So a
 * passing note in a riff reads the same in every bar, and still moves the way
 * the music does. Notes in a melodic line keep their hand positions.
 */
export function anchorPassingNotes(
  hits: readonly Slot[],
  lanes: number[][],
  shapes: ReadonlyMap<number, readonly [number, number]>,
): void {
  const heights = new Map<number, number[]>();
  for (const h of hits) if (h.chord && h.root >= 0) heights.set(h.root % 12, [...(heights.get(h.root % 12) ?? []), h.root]);
  const total = hits.filter((h) => h.chord).length;
  const chords = [...heights]
    .map(([pc, list]) => ({ pc, pitch: list.sort((a, b) => a - b)[(list.length - 1) >> 1], shape: shapes.get(pc)! }))
    // Only chords the song really uses are landmarks; a stray one is a misreading.
    .filter((c) => c.shape && heights.get(c.pc)!.length >= Math.max(2, total * LANDMARK_SHARE))
    .sort((a, b) => a.pitch - b.pitch);
  if (chords.length < 2) return;
  const apart = (a: Slot, b: Slot | undefined) => !b || b.chord || Math.abs(a.i - b.i) >= ALONE_LINES;
  for (const [k, h] of hits.entries()) {
    const beside = [hits[k - 1], hits[k + 1]];
    if (h.chord || h.root < 0 || !beside.every((n) => apart(h, n)) || !beside.some((n) => n?.chord)) continue;
    const own = chords.find((c) => c.pc === h.root % 12 && Math.abs(c.pitch - h.root) <= 12);
    const place = own ?? chords.find((c) => c.pitch >= h.root);
    lanes[k] = [place ? place.shape[0] : chords[chords.length - 1].shape[1]];
  }
}

/** Fewer copies than this cannot say what the riff is. */
const MIN_COPIES = 4;
/** A note in this share of the copies or fewer is not part of the riff. */
const LONE_SHARE = 0.25;

/**
 * A note that hardly any copy of a riff has is left out, so the riff reads the
 * same each time. One both models heard and that is clearly picked stays: that
 * is a real fill or turnaround.
 */
export function dropLoneCopies(places: ReadonlyArray<readonly Slot[]>, share: (t: number) => number): void {
  for (const members of places) {
    if (members.length < MIN_COPIES) continue;
    const on = members.filter((m) => m.on);
    if (on.length > members.length * LONE_SHARE) continue;
    for (const m of on) if (!(m.confirmed && share(m.t) >= CLEAR_STRIKE)) m.on = false;
  }
}
