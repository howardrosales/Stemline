/**
 * What a hand charter does for guitar, using what the transcription knows:
 *   - a stroke is a chord only when a chord is actually played there, and the
 *     same chord is charted the same way all song;
 *   - hammer-ons and pull-offs, which barely make a sound, are still notes.
 *
 * Lanes are hand positions and speed limits are two-thumb limits; both are
 * shared with bass (`bass.ts`).
 */
import type { SourceEvent } from './common';
import type { Slot } from './pitched';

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

/**
 * Chord or single for every stroke, from the transcription. A transcriber can
 * drop a string or invent one, so each root's strokes are also judged together.
 * `fallback` decides where the transcription never says anything about a root.
 */
export function decideVoicedChords(hits: Slot[], fallback: (hit: Slot, k: number) => boolean): void {
  const votes = new Map<number, { chord: number; all: number }>();
  for (const h of hits) {
    if (h.root < 0 || !h.voicing) continue;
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
    const spaced = (k === 0 || h.i - hits[k - 1].i > 1) && !opensRun;
    const v = votes.get(h.root);
    if (!spaced || h.root < 0) h.chord = false;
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
