/**
 * Practice drill: one part of one section of a song, looped, slowed down,
 * speeding back up as it is cleared. It plays through the normal engine on a
 * trimmed copy of the chart, and never touches scores.
 *
 * Also the weak spots: where finished runs went wrong, kept with the song's
 * record so they can be drilled later without playing the song again.
 */
import type { JudgedTarget } from '../scoring/scorer';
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
/** Notes of a chord share a time, and count once. */
const timeKey = (t: number) => Math.round(t * 200);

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

/** One part of one section: what a drill loops. */
export interface DrillSpot {
  section: Section;
  stem: StemId;
}

/** The section, tightened to where this part actually plays in it. */
export function drillRange(song: HighwaySong, section: Section, stem: StemId): Section {
  let first = Infinity;
  let last = -Infinity;
  for (const note of song.stems[stem]) {
    if (note.spotTime < section.start || note.spotTime >= section.end) continue;
    first = Math.min(first, note.spotTime);
    last = Math.max(last, note.type === 'hold' ? note.spotTime + note.length : note.spotTime);
  }
  if (first === Infinity) return section;
  const end = Math.min(section.end, last + 1);
  return {
    index: section.index,
    start: Math.max(section.start, first - 0.5),
    end,
    label: `${clock(first)}–${clock(end)}`,
  };
}

/** The chart a drill plays: that part's notes in that range, and nothing else. */
export function drillSong(song: HighwaySong, section: Section, stem: StemId): HighwaySong {
  const trimmed = trimSong(song, section);
  const stems = { ...trimmed.stems };
  for (const other of SPATIAL_STEM_ORDER) if (other !== stem) stems[other] = [];
  return { ...trimmed, stems };
}

/** A weak spot found in a run, ready to drill. */
export interface WeakSpot extends DrillSpot {
  misses: number;
  /** Targets judged there (a chord is one). */
  total: number;
}

/** A weak spot as kept with a song record. `start`/`end` are the section's. */
export interface SavedSpot {
  stem: StemId;
  start: number;
  end: number;
  missed: number;
  total: number;
  /** Cleared in a drill since the run that found it. */
  drilled?: boolean;
}

/** Fewer misses than this is a slip, not a weak spot. */
export const WEAK_MIN_MISSES = 2;
/** Share of a part's notes a later run must judge to overrule what is saved. */
export const WEAK_RECHECK_SHARE = 0.6;
/** Spots kept per record; the worst three are shown. */
export const WEAK_KEPT = 8;

/** Miss rate, held back on tiny samples so 2 of 2 does not outrank 12 of 20. */
const severity = (missed: number, total: number) => missed / (total + 4);

const worstFirst = (a: { missed: number; total: number }, b: { missed: number; total: number }) =>
  severity(b.missed, b.total) - severity(a.missed, a.total) || b.missed - a.missed;

interface PartTally {
  section: Section;
  stem: StemId;
  missed: number;
  total: number;
  /** Targets charted there, judged or not. */
  charted: number;
}

/** How each part of each section went, for those the run judged at all. */
function tallyParts(song: HighwaySong, targets: readonly JudgedTarget[]): PartTally[] {
  const judged = new Map<string, { stem: StemId; time: number; hit: boolean }>();
  for (const target of targets) {
    const key = `${target.stem}:${timeKey(target.time)}`;
    const known = judged.get(key);
    if (known) known.hit = known.hit && target.hit;
    else judged.set(key, { ...target });
  }
  const all = [...judged.values()];

  const out: PartTally[] = [];
  for (const section of sectionsFor(song)) {
    // Section ends are capped at the duration; a note sitting there still counts.
    const inside = (t: number) => t >= section.start && (t < section.end || t === song.duration);
    for (const stem of SPATIAL_STEM_ORDER) {
      const here = all.filter((t) => t.stem === stem && inside(t.time));
      if (here.length === 0) continue;
      const charted = new Set(song.stems[stem].filter((n) => inside(n.spotTime)).map((n) => timeKey(n.spotTime)));
      out.push({
        section,
        stem,
        missed: here.filter((t) => !t.hit).length,
        total: here.length,
        charted: charted.size,
      });
    }
  }
  return out;
}

/** Where (and on which part) this run struggled most. */
export function weakSpot(song: HighwaySong, targets: readonly JudgedTarget[]): WeakSpot | null {
  const [worst] = tallyParts(song, targets)
    .filter((p) => p.missed >= WEAK_MIN_MISSES)
    .sort(worstFirst);
  if (!worst) return null;
  return {
    section: drillRange(song, worst.section, worst.stem),
    stem: worst.stem,
    misses: worst.missed,
    total: worst.total,
  };
}

/** The current section a saved spot refers to: the one it overlaps most. */
function sectionOf(sections: readonly Section[], spot: SavedSpot): Section | null {
  let best: Section | null = null;
  let most = 0;
  for (const section of sections) {
    const overlap = Math.min(section.end, spot.end) - Math.max(section.start, spot.start);
    if (overlap > most) {
      best = section;
      most = overlap;
    }
  }
  return best && most > (spot.end - spot.start) / 2 ? best : null;
}

/**
 * Folds a finished run into the saved spots. Only what the run really played is
 * re-judged, so switching to other parts never wipes what is known about one.
 */
export function mergeWeakSpots(
  song: HighwaySong,
  previous: readonly SavedSpot[],
  targets: readonly JudgedTarget[]
): SavedSpot[] {
  const sections = sectionsFor(song);
  let spots = [...previous];
  for (const part of tallyParts(song, targets)) {
    const same = (s: SavedSpot) => s.stem === part.stem && sectionOf(sections, s)?.index === part.section.index;
    const known = spots.find(same);
    const weak = part.missed >= WEAK_MIN_MISSES;
    const enough = part.total >= part.charted * WEAK_RECHECK_SHARE;
    // A short visit can add or worsen a spot, never clear or soften one.
    if (!enough && !(weak && (!known || severity(part.missed, part.total) >= severity(known.missed, known.total)))) {
      continue;
    }
    spots = spots.filter((s) => !same(s));
    if (weak) {
      spots.push({
        stem: part.stem,
        start: part.section.start,
        end: part.section.end,
        missed: part.missed,
        total: part.total,
      });
    }
  }
  return spots.sort(worstFirst).slice(0, WEAK_KEPT);
}

export interface ShownSpot extends WeakSpot {
  drilled: boolean;
}

/** Saved spots that still fit this chart, worst first, drilled ones last. */
export function savedSpots(song: HighwaySong, saved: unknown, limit = 3): ShownSpot[] {
  if (!Array.isArray(saved) || saved.length === 0) return [];
  const sections = sectionsFor(song);
  const out: ShownSpot[] = [];
  for (const spot of saved as SavedSpot[]) {
    if (!spot || !SPATIAL_STEM_ORDER.includes(spot.stem) || !(spot.missed > 0) || !(spot.total > 0)) continue;
    const section = sectionOf(sections, spot);
    if (!section) continue;
    if (!song.stems[spot.stem].some((n) => n.spotTime >= section.start && n.spotTime < section.end)) continue;
    out.push({
      section: drillRange(song, section, spot.stem),
      stem: spot.stem,
      misses: spot.missed,
      total: spot.total,
      drilled: spot.drilled === true,
    });
  }
  return out.sort((a, b) => Number(a.drilled) - Number(b.drilled)).slice(0, limit);
}

/** Ticks off the saved spot a cleared drill was on. Null if there is none. */
export function markDrilled(
  song: HighwaySong,
  saved: readonly SavedSpot[],
  spot: DrillSpot
): SavedSpot[] | null {
  const sections = sectionsFor(song);
  const same = (s: SavedSpot) => s.stem === spot.stem && sectionOf(sections, s)?.index === spot.section.index;
  if (!saved.some((s) => same(s) && !s.drilled)) return null;
  return saved.map((s) => (same(s) ? { ...s, drilled: true } : s));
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
  /** Taps that found no note. They count against the pass, like misses. */
  strays: number;
}

export function judgePass(rate: number, hits: number, misses: number, strays = 0): PassResult {
  // A pass with no note judged is not a pass, however much was tapped.
  if (hits + misses === 0) return { rate, cleared: false, share: null, strays };
  // Without the strays, drumming on every lane would clear anything.
  const share = hits / (hits + misses + strays);
  const i = DRILL_RATES.reduce((best, r, k) => (Math.abs(r - rate) < Math.abs(DRILL_RATES[best] - rate) ? k : best), 0);
  if (share >= DRILL_PASS) {
    return i === DRILL_RATES.length - 1
      ? { rate: 1, cleared: true, share, strays }
      : { rate: DRILL_RATES[i + 1], cleared: false, share, strays };
  }
  if (share < DRILL_EASE) return { rate: DRILL_RATES[Math.max(0, i - 1)], cleared: false, share, strays };
  return { rate: DRILL_RATES[i], cleared: false, share, strays };
}
