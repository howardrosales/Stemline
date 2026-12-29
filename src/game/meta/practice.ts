/**
 * Practice drill: one section of a song, looped, slowed down, speeding back up
 * as it is cleared. It plays through the normal engine on a trimmed copy of the
 * chart, and never touches scores or records.
 */
import type { RunMark } from '../scoring/scorer';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';

export const DRILL_RATES: readonly number[] = [0.6, 0.7, 0.8, 0.9, 1];
export const DRILL_START_RATE = 0.7;
/** Share of targets hit that moves up a step / below which it eases off. */
export const DRILL_PASS = 0.9;
export const DRILL_EASE = 0.6;
/** Real seconds of music before the first note of each pass. */
export const DRILL_LEAD_SEC = 2;

export interface Section {
  index: number;
  start: number;
  end: number;
  label: string;
}

const BARS = 8;
const FALLBACK_SEC = 15;

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** Eight-bar slices that have something to play in them. */
export function sectionsFor(song: HighwaySong): Section[] {
  const times = SPATIAL_STEM_ORDER.flatMap((s) => song.stems[s].map((n) => n.spotTime));
  if (times.length === 0) return [];

  const downbeats = [...song.downbeats].sort((a, b) => a - b);
  let edges: number[] = [];
  if (downbeats.length > BARS) {
    for (let i = 0; i < downbeats.length; i += BARS) edges.push(downbeats[i]);
  } else {
    for (let t = 0; t < song.duration; t += FALLBACK_SEC) edges.push(t);
  }
  // Everything before the first edge belongs to the first slice.
  edges[0] = 0;
  edges.push(Math.max(song.duration, ...times) + 0.001);
  // A sliver at the end is folded into the slice before it.
  if (edges.length > 2 && edges[edges.length - 1] - edges[edges.length - 2] < 5) {
    edges.splice(edges.length - 2, 1);
  }

  const out: Section[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const start = edges[i];
    const end = edges[i + 1];
    if (!times.some((t) => t >= start && t < end)) continue;
    const first = times.reduce((a, t) => (t >= start && t < a ? t : a), end);
    out.push({
      index: out.length,
      // Skip long silence at the head of a slice.
      start: Math.max(start, first - 0.5),
      end: Math.min(end, song.duration),
      label: `${clock(first)}–${clock(Math.min(end, song.duration))}`,
    });
  }
  return out;
}

/** The busiest part inside a section. */
export function busiestStem(song: HighwaySong, section: Section): StemId {
  let best: StemId = 'drums';
  let most = -1;
  for (const stem of SPATIAL_STEM_ORDER) {
    const n = song.stems[stem].filter((x) => x.spotTime >= section.start && x.spotTime < section.end).length;
    if (n > most) {
      best = stem;
      most = n;
    }
  }
  return best;
}

export interface WeakSpot {
  section: Section;
  stem: StemId;
  misses: number;
}

/** Where (and on which part) the most notes got away. */
export function weakSpot(song: HighwaySong, marks: readonly RunMark[]): WeakSpot | null {
  let best: WeakSpot | null = null;
  for (const section of sectionsFor(song)) {
    for (const stem of SPATIAL_STEM_ORDER) {
      const misses = marks.filter(
        // A miss is logged just after its note, hence the small shift.
        (m) => m.kind === 'miss' && m.stem === stem && m.time - 0.12 >= section.start && m.time - 0.12 < section.end
      ).length;
      if (misses > (best?.misses ?? 1)) best = { section, stem, misses };
    }
  }
  return best;
}

export function trimSong(song: HighwaySong, section: Section): HighwaySong {
  const stems = { ...song.stems };
  for (const stem of SPATIAL_STEM_ORDER) {
    stems[stem] = song.stems[stem]
      .filter((n) => n.spotTime >= section.start && n.spotTime < section.end)
      .map((n) =>
        n.type === 'hold' && n.spotTime + n.length > section.end
          ? { ...n, length: Math.max(0.1, section.end - n.spotTime) }
          : n
      );
  }
  return { ...song, stems };
}

export interface PassResult {
  rate: number;
  cleared: boolean;
  /** 0..1 share of targets hit, or null if nothing was judged. */
  share: number | null;
}

export function judgePass(rate: number, hits: number, misses: number): PassResult {
  const judged = hits + misses;
  if (judged === 0) return { rate, cleared: false, share: null };
  const share = hits / judged;
  const i = DRILL_RATES.reduce((best, r, k) => (Math.abs(r - rate) < Math.abs(DRILL_RATES[best] - rate) ? k : best), 0);
  if (share >= DRILL_PASS) {
    return i === DRILL_RATES.length - 1
      ? { rate: 1, cleared: true, share }
      : { rate: DRILL_RATES[i + 1], cleared: false, share };
  }
  if (share < DRILL_EASE) return { rate: DRILL_RATES[Math.max(0, i - 1)], cleared: false, share };
  return { rate: DRILL_RATES[i], cleared: false, share };
}
