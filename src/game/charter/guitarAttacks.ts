/**
 * One pick attack, one note.
 *
 * A transcriber writes down pitches, not strokes. On a real (often distorted)
 * guitar it reports one ringing note several times, adds harmonics and
 * neighbouring strings nobody picked, and spreads one strum over two onsets.
 * Charted as written, that is a second note in another lane and a stream of
 * taps where there should be a hold.
 *
 * The stem itself is the check: a picked string leaves an attack in it. Against
 * GuitarSet recordings, a transcribed note with under a fifth of the usual
 * attack was real less than one time in three; with two fifths or more, nineteen
 * times in twenty. Nothing is invented here: notes are only joined or left out.
 */
import { FPS, Features } from './dsp';
import { percentile } from './common';
import type { SourceEvent } from './common';

/** How hard the stem is attacked at `t`, against the usual written stroke nearby (1 = usual). */
export interface AttackShare {
  (t: number): number;
  /** The strongest attack next to `t`: when it is, and its share (without the level check). */
  peak: (t: number) => { at: number; share: number };
}

/** Under this share there is no pick attack to speak of. */
export const NO_ATTACK = 0.2;
/** A level that jumps this much is a stroke, however soft its edge. */
const LEVEL_JUMP = 1.1;
/** Strings of one strum are written at most this far apart (s); 16ths are further. */
const STRUM_SPREAD_SEC = 0.07;
/** ...and the first of them is still ringing this long after the last (s). */
const STRUM_HELD_SEC = 0.08;
/** A piece starting this soon after its own pitch stopped is the same note (s). */
const JOIN_SEC = 0.03;
/** "Still sounding": written at least this far past the moment (s). */
const SOUNDING_SEC = 0.04;
/** The stroke level is the usual one of the notes this far either side (s). */
const LEVEL_SEC = 8;
/** Where nothing is written over a ringing note, only this share of an attack is a note. */
const UNWRITTEN_ATTACK = 0.5;
/** A written onset this close to a moment is a note written there (s). */
const WRITTEN_NEAR_SEC = 0.07;
/** Two notes this close (a fast 16th) have to show two attacks (s). */
export const ONE_ATTACK_SEC = 0.125;
/**
 * Where only one of the two is written, the transcription may simply be late on
 * the attack the audio found: this far apart they can still be one note (s).
 */
const LATE_WRITTEN_SEC = 0.165;
/** Attack peaks nearer than this are one attack (s). */
const APART_SEC = 0.04;
/** The second of two close notes needs a peak at least this strong. */
const SECOND_ATTACK = 0.25;
/** Furthest a fretting hand slurs without picking again (semitones). */
const SLUR_SEMITONES = 5;

export function attackShare(f: Features, attackMix: number, events: readonly SourceEvent[]): AttackShare {
  const strongest = (t: number): { at: number; v: number } => {
    const c = Math.round(t * FPS);
    let v = 0;
    let at = c;
    for (let i = Math.max(0, c - 4); i <= Math.min(f.flux.length - 1, c + 4); i++) {
      const x = (1 - attackMix) * f.flux[i] + attackMix * f.attack[i];
      if (x > v) {
        v = x;
        at = i;
      }
    }
    return { at: at / FPS, v };
  };
  const strength = (t: number) => strongest(t).v;
  const written = events.map((e) => ({ t: e.onset, v: strength(e.onset) })).sort((a, b) => a.t - b.t);
  const usual = percentile(written.map((w) => w.v), 0.75);
  /** One level per stretch of the song, so a quiet verse is judged by its own strokes. */
  const levels = new Map<number, number>();
  const levelAt = (t: number): number => {
    const key = Math.floor(t / LEVEL_SEC);
    let level = levels.get(key);
    if (level === undefined) {
      const near = written.filter((w) => Math.abs(w.t - (key + 0.5) * LEVEL_SEC) <= LEVEL_SEC).map((w) => w.v);
      // Never far under the song's own level: a passage of pure ringing has no strokes to learn from.
      level = Math.max(percentile(near, 0.75), usual * 0.5);
      levels.set(key, level);
    }
    return level;
  };
  /** Mean level of the stem between two moments. */
  const loudness = (from: number, to: number): number => {
    let sum = 0;
    let n = 0;
    for (let i = Math.max(0, Math.round(from * FPS)); i < Math.min(f.rms.length, Math.round(to * FPS)); i++, n++) {
      sum += f.rms[i];
    }
    return n ? sum / n : 0;
  };
  const share = (t: number) => {
    const level = levelAt(t);
    if (level <= 0 || loudness(t + 0.01, t + 0.07) > loudness(t - 0.07, t - 0.01) * LEVEL_JUMP) return 1;
    return strength(t) / level;
  };
  return Object.assign(share, {
    peak: (t: number) => {
      const { at, v } = strongest(t);
      const level = levelAt(t);
      return { at, share: level > 0 ? v / level : 1 };
    },
  });
}

const endOf = (e: SourceEvent) => e.offset ?? e.onset;

/**
 * The transcription as strokes a player made. `events` need not be sorted; the
 * result is in onset order.
 *
 *  1. Strings of one strum get one onset, so it is one stroke and not two notes.
 *  2. A pitch reported again with no new attack while it sounds (or right as it
 *     stops) is the same note: one longer note, which can be held.
 *  3. Another pitch appearing with no attack over a note that goes on ringing is
 *     a harmonic or a late-heard string: left out.
 *
 * A hammer-on or pull-off makes no attack either, but it takes over from the
 * note before it (same string), and is kept.
 */
export function tidyGuitarEvents(events: readonly SourceEvent[], share: AttackShare): SourceEvent[] {
  const sorted = events
    .filter((e) => Number.isFinite(e.onset))
    .map((e) => ({ ...e }))
    .sort((a, b) => a.onset - b.onset || (a.pitch ?? 0) - (b.pitch ?? 0));

  let head: SourceEvent | undefined;
  for (const e of sorted) {
    if (
      head && e.onset - head.onset <= STRUM_SPREAD_SEC && e.pitch !== head.pitch &&
      endOf(head) >= e.onset + STRUM_HELD_SEC
    ) {
      // Keeps its release; only the start moves onto the stroke's.
      e.onset = head.onset;
    } else head = e;
  }

  const kept: SourceEvent[] = [];
  /** The latest kept note of each pitch. */
  const last = new Map<number, SourceEvent>();
  for (const e of sorted) {
    if (e.pitch === undefined) {
      kept.push(e);
      continue;
    }
    const strength = share(e.onset);
    const same = last.get(e.pitch);
    if (same && e.onset - endOf(same) <= JOIN_SEC && e.onset > same.onset && strength < NO_ATTACK && (e.agree ?? 0) < 2) {
      same.offset = Math.max(endOf(same), endOf(e));
      if ((e.agree ?? 0) > (same.agree ?? 0)) same.agree = e.agree;
      continue;
    }
    if (strength < NO_ATTACK && (e.agree ?? 0) < 2 && !e.gesture && isExtra(e, kept)) continue;
    kept.push(e);
    last.set(e.pitch, e);
  }
  return kept;
}

/** With no attack of its own: is `e` something other than a slurred note? */
function isExtra(e: SourceEvent, before: readonly SourceEvent[]): boolean {
  let ringing = false;
  let slurred = false;
  for (let i = before.length - 1; i >= 0 && i >= before.length - 12; i--) {
    const p = before[i];
    if (p.pitch === undefined || p.onset >= e.onset - SOUNDING_SEC) continue;
    const end = endOf(p);
    const step = Math.abs(e.pitch! - p.pitch);
    if (step > 0 && step <= SLUR_SEMITONES && end >= e.onset - 0.05 && end <= e.onset + 0.08) slurred = true;
    if (end > e.onset + 0.08) ringing = true;
  }
  return ringing && !slurred;
}

/**
 * A peak in the stem where nothing is written, while a written note rings
 * through it, is that note wavering (distortion, vibrato, a beating chord) and
 * not a new one. A clear attack still counts: the transcriber misses notes.
 */
export function isWaver(events: readonly SourceEvent[], t: number, share: AttackShare): boolean {
  let ringing = false;
  for (const e of events) {
    if (Math.abs(e.onset - t) <= WRITTEN_NEAR_SEC) return false;
    if (e.onset < t && endOf(e) > t + SOUNDING_SEC) ringing = true;
  }
  return ringing && share(t) < UNWRITTEN_ATTACK;
}

/**
 * Do the notes at `a` and `b` (a fast 16th apart at most) come from one pick
 * attack? A strum, or a late transcription of the note already found.
 */
export function isOneAttack(a: number, b: number, share: AttackShare, halfWritten = false): boolean {
  if (b - a >= (halfWritten ? LATE_WRITTEN_SEC : ONE_ATTACK_SEC)) return false;
  const first = share.peak(a);
  const second = share.peak(b);
  const needed = halfWritten ? UNWRITTEN_ATTACK : SECOND_ATTACK;
  return Math.abs(second.at - first.at) < APART_SEC || Math.min(first.share, second.share) < needed;
}
