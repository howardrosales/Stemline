/**
 * Bass sustains, the way a hand charter writes them: the hold lasts as long as
 * the note is played, and no longer.
 *
 *   - Two witnesses. A note the transcription wrote long is held while the stem
 *     is still heard, however far it has faded (a plucked whole note is down to
 *     a fraction of its attack by its end). The transcription alone never makes
 *     a sustain.
 *   - A bass string plays one note at a time: the hold ends where the next
 *     written note starts, even one Standard leaves out (a ghost, a thinned 16th).
 *   - A muted pluck stays a tap, whatever rings on behind it.
 *   - Time to let go, an end on the 16th grid, and repeated bars that hold alike
 *     (the same helpers as guitar).
 */
import type { PatternBars, SourceEvent, Strike } from './common';
import { Planned, alikeInRepeats, onLine, releaseRoom } from './guitar';
import type { Slot } from './pitched';

/** A written note this long (beats) is held for as long as it is still heard. */
const WRITTEN_BEATS = 1.2;
/**
 * Below about 85 BPM a held quarter note is long enough to drag a tail (a
 * dotted 8th, half a second or more, and a 16th to let go). Faster than that a
 * walking line is tapped.
 */
const SLOW_PERIOD_SEC = 0.7;
const SLOW_GAP_BEATS = 0.95;
const SLOW_WRITTEN_BEATS = 0.85;
/** A written note shorter than this is muted: no amount of ringing holds it. */
const MUTED_BEATS = 0.5;
/** How faint a written note may fade and still be held (share of its attack). */
const WRITTEN_FLOOR = 0.1;
/** With nothing written the ring is the only witness, so it must stay stronger. */
const UNWRITTEN_FLOOR = 0.25;
/** A ring this much of the way to the next note fills the gap. */
const FILLS_GAP = 0.85;
const FILLS_BEATS = 6;
/** Never under this many beats, nor this many seconds. */
const MIN_BEATS = 0.65;
/** A shade under guitar's: a dotted quarter at 150 BPM is still worth holding. */
const MIN_SEC = 0.4;
const MAX_BEATS = 11;
/** A transcribed onset this close to a strike is that strike (s). */
const SAME_SEC = 0.07;
/** Slack between one written note ending and the next starting (s). */
const JOIN_SEC = 0.05;

export interface BassSustainContext {
  lines: readonly number[];
  phase: number;
  patterns?: PatternBars;
  /** Smallest distance to the next note, in beats, that leaves room for a hold. */
  holdGapBeats: number;
  /** Beats the ring must last before it makes a sustain on its own. */
  holdMinBeats: number;
  /** Ring floor for a sustain the audio makes on its own (share of the attack). */
  ringFloor: number;
  /** Seconds per beat where note `k` sits. */
  period: (k: number) => number;
  /** How long note `k` is heard, up to `gap` later, down to `floor` of its attack (s). */
  ring: (k: number, gap: number, floor: number) => number;
  /** Cleaned transcription without overtones, in onset order. */
  events: readonly SourceEvent[];
  /** Is there a real attack in the stem at `t`? */
  struck: (t: number) => boolean;
}

/**
 * The note written at `t`: how long it is (seconds from `t`, undefined when
 * nothing was written or it has no release) and where the next note cuts it off.
 */
export function writtenNote(
  events: readonly SourceEvent[],
  t: number,
  until: number,
  struck: (t: number) => boolean,
): { length?: number; cut: number } {
  // First onset that could be this strike.
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].onset < t - SAME_SEC) lo = mid + 1;
    else hi = mid;
  }
  let own = -1;
  for (let k = lo; k < events.length && events[k].onset <= t + SAME_SEC; k++) {
    if (own < 0 || Math.abs(events[k].onset - t) < Math.abs(events[own].onset - t)) own = k;
  }
  const note = own < 0 ? undefined : events[own];
  let end = note?.offset ?? note?.onset ?? t;
  const released = note !== undefined && end > note.onset;

  let cut = Infinity;
  for (let k = own < 0 ? lo : own + 1; k < events.length; k++) {
    const next = events[k];
    if (next.onset <= t + SAME_SEC) continue;
    if (next.onset > t + until) break;
    // One long note reported in pieces: same pitch, joined up, never re-plucked.
    if (released && next.pitch === note.pitch && next.onset <= end + JOIN_SEC && !struck(next.onset)) {
      end = Math.max(end, next.offset ?? next.onset);
      continue;
    }
    // Overlapping the held note with nothing to hear is a misreading, not a new pluck.
    if (released && end > next.onset + JOIN_SEC && !struck(next.onset)) continue;
    cut = next.onset - t;
    break;
  }
  return { length: released ? end - t : undefined, cut };
}

export function bassSustains(hits: readonly Slot[], lanes: readonly number[][], ctx: BassSustainContext): Strike[] {
  const plan: Planned[] = hits.map((s, k) => {
    const period = ctx.period(k);
    const next = hits[k + 1]?.t ?? s.t + 16 * period;
    const gap = next - s.t;
    const min = Math.max(MIN_BEATS * period, MIN_SEC);
    const { length, cut } = writtenNote(ctx.events, s.t, Math.min(gap, MAX_BEATS * period), ctx.struck);
    const room = Math.min(gap - releaseRoom(lanes[k], lanes[k + 1], period), cut, MAX_BEATS * period);
    let len = 0;
    /** Seconds the note is heard at all, for lending a repeat's sustain. */
    let heard = 0;
    const muted = length !== undefined && length < MUTED_BEATS * period;
    // Slow songs only, and only a note the transcription wrote as held.
    const heldQuarter =
      period > SLOW_PERIOD_SEC + 0.001 && length !== undefined && length >= period * SLOW_WRITTEN_BEATS &&
      gap >= period * SLOW_GAP_BEATS;
    if (!muted && (gap >= period * ctx.holdGapBeats || heldQuarter) && room >= min - 0.005) {
      const ring = ctx.ring(k, gap, ctx.ringFloor);
      heard = ring;
      if (ring >= Math.min(gap * FILLS_GAP, period * FILLS_BEATS) && ring >= period * ctx.holdMinBeats) len = ring;
      if (length === undefined) {
        const faded = ctx.ring(k, gap, UNWRITTEN_FLOOR);
        heard = faded;
        if (faded >= period * WRITTEN_BEATS) len = Math.max(len, faded);
      } else if (length >= period * (heldQuarter ? SLOW_WRITTEN_BEATS : WRITTEN_BEATS)) {
        heard = Math.min(length, ctx.ring(k, gap, WRITTEN_FLOOR));
        len = Math.max(len, heard);
      }
      len = Math.min(len, room);
      if (len < min - 0.005) len = 0;
    }
    return { len: len ? onLine(ctx.lines, s, len, room) : 0, heard: muted ? 0 : heard, room, min };
  });

  alikeInRepeats(hits, lanes, plan, ctx);

  return hits.map((s, k) => ({ t: s.t, lanes: lanes[k], len: plan[k].len, chord: false }));
}
