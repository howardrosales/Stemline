/**
 * Bends, slides and vibrato. A transcriber has only semitones to write with, so
 * one string being pushed, slid or shaken comes out as a string of short notes.
 * A hand charter hears one gesture: one note, held.
 *
 * A hammer-on or pull-off is written the same way but is a real note, and only
 * the audio tells them apart: a fretted change jumps, a bent string passes
 * through the pitches in between. So a written note is folded into the one
 * before it only when all of this holds:
 *   - both are single notes, at most two semitones apart, joined end to start;
 *   - nothing picks it (no attack in the stem);
 *   - the stem is heard gliding from one pitch to the other.
 * Anything unclear is left as written. Nothing is added or moved.
 */
import { SR } from './dsp';
import type { SourceEvent } from './common';

/** Furthest apart two written steps of one gesture are (semitones). */
const STEP = 2;
/** Furthest a gesture travels from the note that was picked (a long slide). */
const REACH = 5;
/** The next piece starts this close to where the one before ends (s). */
const JOIN_BEFORE_SEC = 0.08;
const JOIN_AFTER_SEC = 0.05;
/** Notes this close together are one stroke, not a gesture (s). */
const SAME_STROKE_SEC = 0.025;

/** Pitch is read every HOP over this far either side of the join (s). */
const HOP_SEC = 0.01;
const AROUND_SEC = 0.1;
/** Short, so that a jump stays a jump: two periods of the pitch, at least this (samples). */
const MIN_WINDOW = 384;
/** A jump shows at most a couple of mixed readings in a row; a glide shows more. */
const GLIDE_READINGS = 4;
/** No glide moves further than this between two readings (semitones). */
const MAX_JUMP = 0.7;
/** Less periodic than this and the reading says nothing. */
const CLEAR = 0.6;

/** Fractional MIDI pitch of the window centred on `t`, searched within `low..high`. */
function pitchAt(pcm: Float32Array, t: number, low: number, high: number): number | undefined {
  const lagOf = (midi: number) => SR / (440 * 2 ** ((midi - 69) / 12));
  const min = Math.max(2, Math.floor(lagOf(high)));
  const max = Math.ceil(lagOf(low));
  const window = Math.max(MIN_WINDOW, 2 * max);
  const start = Math.round(t * SR) - (window >> 1);
  if (start < 0 || start + window + max + 1 >= pcm.length) return undefined;

  let energy = 0;
  for (let i = start; i < start + window; i++) energy += pcm[i] * pcm[i];
  const score = (lag: number): number => {
    let r = 0;
    let lagged = 0;
    for (let i = start; i < start + window; i++) {
      r += pcm[i] * pcm[i + lag];
      lagged += pcm[i + lag] * pcm[i + lag];
    }
    return energy && lagged ? r / Math.sqrt(energy * lagged) : 0;
  };

  const scores: number[] = [];
  for (let lag = min - 1; lag <= max + 1; lag++) scores.push(score(lag));
  let best = 1;
  for (let k = 2; k < scores.length - 1; k++) if (scores[k] > scores[best]) best = k;
  if (scores[best] < CLEAR) return undefined;
  const [l, c, r] = [scores[best - 1], scores[best], scores[best + 1]];
  const bend = l - 2 * c + r;
  const lag = min - 1 + best + (bend < 0 ? (0.5 * (l - r)) / bend : 0);
  return 69 + 12 * Math.log2(SR / lag / 440);
}

/**
 * Is the pitch around `t` moving smoothly between two places? A bend, slide or
 * vibrato shows many readings in between and none far from the one before. A
 * fretted change shows two places and a jump; noise shows jumps too.
 */
export function glides(pcm: Float32Array, t: number, from: number, to: number): boolean {
  const low = Math.min(from, to) - 1.5;
  const high = Math.max(from, to) + 1.5;
  const readings: number[] = [];
  for (let at = t - AROUND_SEC; at <= t + AROUND_SEC + 1e-6; at += HOP_SEC) {
    const p = pitchAt(pcm, at, low, high);
    if (p !== undefined) readings.push(p);
  }
  if (readings.length < 12) return false;
  if (readings.some((p, i) => i > 0 && Math.abs(p - readings[i - 1]) > MAX_JUMP)) return false;
  // Judged against what is actually heard, so a detuned guitar reads the same.
  const sorted = [...readings].sort((a, b) => a - b);
  const bottom = sorted[Math.floor(sorted.length * 0.1)];
  const travel = sorted[Math.floor(sorted.length * 0.9)] - bottom;
  if (travel < 0.5) return false;
  let run = 0;
  return readings.some((p) => {
    run = p > bottom + travel * 0.07 && p < bottom + travel * 0.93 ? run + 1 : 0;
    return run >= GLIDE_READINGS;
  });
}

/** Folds the written pieces of each bend, slide or vibrato into the picked note. */
export function foldGuitarBends(
  events: readonly SourceEvent[],
  pcm: Float32Array,
  struck: (t: number) => boolean,
): SourceEvent[] {
  const sorted = events.filter((e) => Number.isFinite(e.onset)).sort((a, b) => a.onset - b.onset);
  const alone = (k: number) =>
    (k === 0 || sorted[k].onset - sorted[k - 1].onset > SAME_STROKE_SEC) &&
    (k + 1 === sorted.length || sorted[k + 1].onset - sorted[k].onset > SAME_STROKE_SEC);

  const out: SourceEvent[] = [];
  for (let i = 0; i < sorted.length; ) {
    const head = sorted[i];
    let last = head;
    let j = i + 1;
    for (; alone(i) && j < sorted.length && alone(j); j++) {
      const piece = sorted[j];
      if (head.pitch === undefined || piece.pitch === undefined || last.pitch === undefined) break;
      if (last.offset === undefined || piece.offset === undefined) break;
      const step = piece.pitch - last.pitch;
      if (!step || Math.abs(step) > STEP || Math.abs(piece.pitch - head.pitch) > REACH) break;
      const gap = piece.onset - last.offset;
      if (gap < -JOIN_BEFORE_SEC || gap > JOIN_AFTER_SEC || struck(piece.onset)) break;
      if (!glides(pcm, piece.onset, last.pitch, piece.pitch)) break;
      last = piece;
    }
    out.push(last === head ? head : { ...head, offset: Math.max(head.offset ?? head.onset, last.offset!), gesture: true });
    i = last === head ? i + 1 : j;
  }
  return out;
}
