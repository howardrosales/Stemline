/**
 * Standard rules a hand charter applies that need more than the audio: the song's
 * structure and the second transcriber's opinion, both written by the Kaggle
 * script, plus the two-thumb rule for fast strummed chords.
 *
 *   - Calm sections breathe. Intro, verse, bridge and outro keep fast runs short;
 *     the chorus and instrumental keep the full allowance, and so does the last
 *     bar before a new section (the fill or turnaround).
 *   - A doubtful note is left out. Only one of two transcribers heard it, it is
 *     on an off-16th and it has no clear attack.
 *   - A fast stream of chords is chugged: chords stay on the beats and accents,
 *     the strokes between them are one thumb on the chord's lower lane.
 *
 * Every rule only takes away. Without sections or a second opinion (older
 * analysis.json, one transcriber) the first two do nothing.
 */
import type { SongSection } from '../types';
import type { SourceEvent } from './common';

/* -------------------------------- structure -------------------------------- */

/** Longest run of fast notes in a calm section (elsewhere the part's own limit). */
export const CALM_RUN = 3;

const CALM: ReadonlySet<string> = new Set(['intro', 'verse', 'bridge', 'outro']);
/** What a calm section is calm compared with. */
const PEAK: ReadonlySet<string> = new Set(['chorus', 'inst']);
/** Section edges and downbeats come from different models (s). */
const EDGE_SEC = 0.07;

/**
 * Which grid lines sit in a calm part of the song, or undefined when the
 * structure gives no contrast to work with (no sections, or all one kind):
 * a label alone says nothing about how busy a song should be.
 */
export function calmLines(
  sections: readonly SongSection[] | undefined,
  lines: readonly number[],
  downbeats: readonly number[],
  period: number,
): boolean[] | undefined {
  const parts = (sections ?? [])
    .filter((s) => s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start && s.label !== 'silence')
    .map((s) => ({
      label: s.label,
      from: Number.isFinite(s.downbeatStart) ? s.downbeatStart! : s.start,
      to: s.end,
    }))
    .sort((a, b) => a.from - b.from);
  if (!parts.some((p) => CALM.has(p.label)) || !parts.some((p) => PEAK.has(p.label))) return undefined;

  const calm = new Array<boolean>(lines.length).fill(false);
  const bars = [...downbeats].sort((x, y) => x - y);
  parts.forEach((p, k) => {
    if (!CALM.has(p.label)) return;
    const next = parts[k + 1];
    let to = next ? Math.min(p.to, next.from) : p.to;
    if (next) {
      // The last bar leads into what comes next: it keeps its fill.
      const bar = bars.filter((d) => d < to - period).pop();
      to = bar !== undefined && bar > to - 8 * period ? bar : to - 4 * period;
    }
    for (let i = 0; i < lines.length; i++) {
      if (lines[i] >= p.from - EDGE_SEC && lines[i] < to - EDGE_SEC) calm[i] = true;
    }
  });
  return calm;
}

/* ------------------------------ second opinion ----------------------------- */

/** Below this share of confirmed notes the second model did not really run. */
const MIN_CONFIRMED_SHARE = 0.4;
const MIN_CONFIRMED = 8;

/**
 * Did a second model check this stem? Without one the script marks every note
 * `agree: 1`, which then means "not checked", not "doubtful".
 */
export function hasSecondOpinion(events: readonly SourceEvent[]): boolean {
  let marked = 0;
  let confirmed = 0;
  for (const e of events) {
    if (e.agree === undefined) continue;
    marked++;
    if (e.agree >= 2) confirmed++;
  }
  return confirmed >= Math.max(MIN_CONFIRMED, marked * MIN_CONFIRMED_SHARE);
}

/** What the two models say about the notes near `t`; undefined when neither wrote one. */
export function opinionAt(events: readonly SourceEvent[], t: number, reach = 0.05): 'confirmed' | 'doubtful' | undefined {
  let found: 'doubtful' | undefined;
  for (const e of events) {
    if (Math.abs(e.onset - t) > reach) continue;
    if ((e.agree ?? 0) >= 2) return 'confirmed';
    if (e.agree === 1) found = 'doubtful';
  }
  return found;
}

/* ------------------------------- chord streams ----------------------------- */

/** Chords closer than this would have both thumbs pumping (8ths above 120 BPM). */
export const CHORD_STREAM_SEC = 0.25;

/**
 * In a fast stream of chords only the ones on a beat, and the accented ones,
 * take both thumbs. The rest become single notes (lanes put them on the chord's
 * lower lane, so it reads as a chug). Piano has the same rule in `piano.ts`.
 * `hits` are in time order, four grid lines to a beat.
 */
export function easeChordStreams(hits: ReadonlyArray<{ i: number; t: number; chord: boolean; accent?: boolean }>): void {
  let last = -Infinity;
  for (const h of hits) {
    if (!h.chord) continue;
    const close = h.t - last < CHORD_STREAM_SEC;
    last = h.t;
    if (close && h.i % 4 !== 0 && !h.accent) h.chord = false;
  }
}
