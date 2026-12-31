/**
 * Bass: the extra evidence a hand charter uses to decide what a sound is.
 *
 *   - A slide is one gesture. The transcription writes it as a string of tiny
 *     semitone notes with no pluck of their own; they belong to the note before.
 *   - A thump that nothing wrote down and that does not ring (drum bleed, a
 *     click) is not a bass note.
 *   - A note with no written pitch is listened to: the second transcriber's
 *     note first, then the audio itself.
 *
 * None of these adds a note or moves one in time.
 */
import { Features, FPS } from './dsp';
import type { SourceEvent } from './common';

/* ---------------------------------- slides --------------------------------- */

/**
 * Longest piece a slide is written in (s). Under the closest spacing Standard
 * charts (`BASS_LIMITS.minGap`), so no legato run it could show is folded away.
 */
const SLIDE_PIECE_SEC = 0.105;
/** Furthest apart two pieces of one slide step (semitones). */
const SLIDE_STEP = 2;
/** A piece starts where the one before it ends (s). */
const SLIDE_JOIN_SEC = 0.05;
/** Fewer pieces than this is a hammer-on or a grace note, which is played. */
const SLIDE_MIN_PIECES = 2;

/**
 * Folds the pieces of a slide into the note they slide from. A piece is short,
 * joined to the note before, a step or less away in the same direction as the
 * last one, and has no attack. A plucked chromatic run has attacks, so it stays.
 * For cleaned events in onset order.
 */
export function foldBassSlides(events: readonly SourceEvent[], struck: (t: number) => boolean): SourceEvent[] {
  const out: SourceEvent[] = [];
  for (let i = 0; i < events.length; ) {
    const head = events[i];
    let last = head;
    let way = 0;
    let j = i + 1;
    for (; j < events.length; j++) {
      const piece = events[j];
      if (last.offset === undefined || piece.offset === undefined) break;
      if (last.pitch === undefined || piece.pitch === undefined) break;
      const step = piece.pitch - last.pitch;
      if (!step || Math.abs(step) > SLIDE_STEP || (way && Math.sign(step) !== way)) break;
      if (piece.offset - piece.onset > SLIDE_PIECE_SEC) break;
      if (Math.abs(piece.onset - last.offset) > SLIDE_JOIN_SEC || struck(piece.onset)) break;
      way = Math.sign(step);
      last = piece;
    }
    if (j - i - 1 >= SLIDE_MIN_PIECES) {
      out.push({ ...head, offset: last.offset });
      i = j;
    } else {
      out.push(head);
      i += 1;
    }
  }
  return out;
}

/* ---------------------------------- thumps --------------------------------- */

/** A written onset this close to a grid line is that note (s). */
const HEARD_SEC = 0.07;
/** How far around a note the transcription is judged (s). */
const TRUST_SEC = 4;
/** It is trusted there when it wrote at least this many of the ringing notes... */
const TRUST_NOTES = 4;
/** ...and this share of them. */
const TRUST_SHARE = 0.75;
/** A plucked string is still sounding this long after its attack (s). */
const RING_SEC = 0.12;
/** Below this share of its own peak by then, it was a click or a thump. */
const RING_SHARE = 0.3;

interface Spot {
  t: number;
  on: boolean;
  heard: boolean;
}

function anyNear(sorted: readonly number[], t: number, reach: number): boolean {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < t - reach) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length && sorted[lo] <= t + reach;
}

/** Does the sound at `t` die away at once? */
function diesAtOnce(rms: Float32Array, t: number): boolean {
  const max = (from: number, to: number): number => {
    let v = 0;
    for (let i = Math.max(0, from); i <= Math.min(rms.length - 1, to); i++) v = Math.max(v, rms[i]);
    return v;
  };
  const c = Math.round(t * FPS);
  const later = Math.round((t + RING_SEC) * FPS);
  return max(later, later + 3) < max(c - 5, c + 5) * RING_SHARE;
}

/**
 * Switches off notes that neither transcriber wrote and that do not ring, but
 * only where the transcription is plainly following the part: of the notes
 * around it that do ring, it wrote most. Elsewhere the audio is the only
 * witness and everything stays. `written` = onsets from both, sorted.
 */
export function dropBassThumps(slots: Spot[], written: readonly number[], f: Pick<Features, 'rms'>): void {
  if (!written.length) return;
  const notes = slots
    .filter((s) => s.on)
    .map((s) => ({ s, wrote: anyNear(written, s.t, HEARD_SEC), dies: diesAtOnce(f.rms, s.t) }));
  let lo = 0;
  let hi = 0;
  let ringing = 0;
  let known = 0;
  const count = (k: number, by: 1 | -1) => {
    if (notes[k].dies) return;
    ringing += by;
    if (notes[k].wrote) known += by;
  };
  const doomed: Spot[] = [];
  for (const { s, wrote, dies } of notes) {
    while (hi < notes.length && notes[hi].s.t <= s.t + TRUST_SEC) count(hi++, 1);
    while (notes[lo].s.t < s.t - TRUST_SEC) count(lo++, -1);
    if (!wrote && dies && known >= TRUST_NOTES && known >= ringing * TRUST_SHARE) doomed.push(s);
  }
  // Both flags, so a repeated bar cannot vote it back in.
  for (const s of doomed) s.on = s.heard = false;
}

/* ---------------------------------- pitch ---------------------------------- */

/** The second transcriber's note this close to a strike names it (s). */
const WITNESS_SEC = 0.07;

/**
 * Gives every note a pitch, so lanes follow the line even where the first
 * transcriber lost it. Without this, a passage it missed takes the last pitch
 * it did write and lands on one lane.
 *
 * `witness` = the second model's own notes; `listen` = pitch from the audio
 * (-1 when unclear). An audio reading is kept within an octave of the note
 * before, since its usual mistake is to be an octave or two out.
 */
export function fillBassPitches(
  hits: ReadonlyArray<{ t: number; root: number }>,
  witness: readonly SourceEvent[],
  listen: (t: number) => number,
): void {
  let before = hits.find((h) => h.root >= 0)?.root ?? -1;
  for (const h of hits) {
    if (h.root < 0) {
      let near: SourceEvent | undefined;
      for (const e of witness) {
        const off = Math.abs(e.onset - h.t);
        if (e.pitch !== undefined && off <= WITNESS_SEC && (!near || off < Math.abs(near.onset - h.t))) near = e;
      }
      if (near) h.root = near.pitch!;
      else {
        let p = listen(h.t);
        if (p >= 0 && before >= 0) {
          while (p - before > 12) p -= 12;
          while (before - p > 12) p += 12;
        }
        h.root = p;
      }
    }
    if (h.root >= 0) before = h.root;
  }
}
