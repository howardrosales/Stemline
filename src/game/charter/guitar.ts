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

/**
 * Chord shapes, lowest chord first, one finger on each half of the highway: a
 * two-note chord is two separate touches, so each thumb must get one of them.
 * Entry `i` on 4 lanes is the same chord as entry `i` on 5 (`laneLayout.ts`).
 */
export const CHORD_SHAPES: Readonly<Record<4 | 5, ReadonlyArray<readonly [number, number]>>> = {
  4: [[0, 2], [1, 2], [0, 3], [1, 3]],
  5: [[0, 2], [1, 3], [0, 4], [2, 4]],
};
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
