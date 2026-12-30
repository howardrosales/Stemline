/**
 * Grades, clear lamps, chart levels and the player rating. Pure functions over
 * the chart and the run report: nothing here changes judging or scoring.
 *
 * Stem switching means no run can play every note, so a run is measured by what
 * it actually played:
 *  - accuracy comes from the judged targets (as before);
 *  - participation compares how many targets were judged with a typical part,
 *    so parking on a near-silent stem cannot earn an S;
 *  - the run's level is the level of the parts played, weighted by targets.
 */
import type { RunReport } from '../scoring/report';
import { ChartNote, HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import type { Grade, Lamp } from '../../model/records';
export type { Grade, Lamp } from '../../model/records';

export const GRADE_ORDER: readonly Grade[] = ['D', 'C', 'B', 'A', 'S', 'SS'];
export const LAMP_ORDER: readonly Lamp[] = ['none', 'clear', 'fc', 'ap'];
export const GRADE_AT: Record<Grade, number> = { D: 0, C: 0.62, B: 0.76, A: 0.86, S: 0.94, SS: 0.98 };
export const GRADE_COLORS: Record<Grade, string> = {
  D: '#9AA1AC',
  C: '#C9B79A',
  B: '#7BA7FF',
  A: '#63D9C9',
  S: '#FFD86B',
  SS: '#FFF3C4',
};
export const LAMP_LABELS: Record<Lamp, string> = {
  none: '',
  clear: 'Clear',
  fc: 'Full combo',
  ap: 'All pocket',
};

/** Share of a typical part a run must judge to be eligible for S, FC and AP. */
export const FULL_PARTICIPATION = 0.8;
const LOW_PARTICIPATION = 0.4;
const MIN_LAMP_HITS = 20;
const TIMING_WEIGHT = { pocket: 1, tight: 0.85, loose: 0.6 };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Separately tappable targets: a barred chord is one, as the scorer counts it. */
export function targetCount(notes: readonly ChartNote[]): number {
  const seen = new Set<string>();
  for (const n of notes) seen.add(n.chordId ?? n.id);
  return seen.size;
}

/** 1 (a few slow taps) to 15 (relentless). 0 for a part with no notes. */
export function stemLevel(notes: readonly ChartNote[]): number {
  if (notes.length === 0) return 0;
  const atTime = new Map<number, number>();
  for (const n of notes) {
    const key = Math.round(n.spotTime * 100);
    atTime.set(key, (atTime.get(key) ?? 0) + 1);
  }
  const times = [...atTime.keys()].sort((a, b) => a - b).map((k) => k / 100);

  // Average over the time the part is actually playing, not the silences.
  let airtime = 1;
  for (let i = 1; i < times.length; i++) airtime += Math.min(2, times[i] - times[i - 1]);
  const average = times.length / airtime;

  // The busy stretches: 90th percentile of 4 second windows.
  const windows: number[] = [];
  let end = 0;
  for (let i = 0; i < times.length; i++) {
    while (end < times.length && times[end] < times[i] + 4) end += 1;
    windows.push((end - i) / 4);
  }
  windows.sort((a, b) => a - b);
  const peak = windows[Math.floor((windows.length - 1) * 0.9)];

  let doubles = 0;
  for (const count of atTime.values()) if (count > 1) doubles += 1;

  const raw = 1 + (average * 0.45 + peak * 0.55) * 1.8 + (doubles / times.length) * 1.5;
  return Math.round(clamp(raw, 1, 15));
}

const levelCache = new WeakMap<HighwaySong, Record<StemId, number>>();

export function stemLevels(song: HighwaySong): Record<StemId, number> {
  let out = levelCache.get(song);
  if (!out) {
    out = { drums: 0, bass: 0, guitar: 0, piano: 0, other: 0 };
    for (const stem of SPATIAL_STEM_ORDER) out[stem] = stemLevel(song.stems[stem]);
    levelCache.set(song, out);
  }
  return out;
}

/** "Lv 3–9": the easiest and hardest part on offer. */
export function levelRangeLabel(song: HighwaySong): string {
  const levels = Object.values(stemLevels(song)).filter((l) => l > 0);
  if (levels.length === 0) return 'Lv –';
  const lo = Math.min(...levels);
  const hi = Math.max(...levels);
  return lo === hi ? `Lv ${lo}` : `Lv ${lo}–${hi}`;
}

/** Targets in the median part of this song. */
export function typicalTargets(song: HighwaySong): number {
  const counts = SPATIAL_STEM_ORDER.map((s) => targetCount(song.stems[s]))
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (counts.length === 0) return 0;
  const mid = Math.floor(counts.length / 2);
  return counts.length % 2 ? counts[mid] : Math.round((counts[mid - 1] + counts[mid]) / 2);
}

export interface RunGrade {
  grade: Grade;
  lamp: Lamp;
  participation: number;
  /** Level of the parts actually played. */
  level: number;
  /** What this run is worth toward the player rating. */
  rating: number;
}

export function gradeFor(accuracy: number, participation: number): Grade {
  let grade: Grade = 'D';
  for (const g of GRADE_ORDER) if (accuracy >= GRADE_AT[g] - 1e-9) grade = g;
  const cap: Grade =
    participation < LOW_PARTICIPATION ? 'C' : participation < FULL_PARTICIPATION ? 'A' : 'SS';
  return GRADE_ORDER.indexOf(grade) > GRADE_ORDER.indexOf(cap) ? cap : grade;
}

const QUALITY_CURVE: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0],
  [0.62, 0.25],
  [0.76, 0.55],
  [0.86, 0.8],
  [0.94, 1],
  [0.98, 1.12],
  [1, 1.2],
];

function quality(accuracy: number): number {
  if (accuracy <= QUALITY_CURVE[0][0]) return 0;
  for (let i = 1; i < QUALITY_CURVE.length; i++) {
    const [x1, y1] = QUALITY_CURVE[i];
    if (accuracy <= x1) {
      const [x0, y0] = QUALITY_CURVE[i - 1];
      return y0 + ((accuracy - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return QUALITY_CURVE[QUALITY_CURVE.length - 1][1];
}

export function gradeRun(song: HighwaySong, report: RunReport, duration: number): RunGrade {
  const levels = stemLevels(song);
  let judged = 0;
  let weighted = 0;
  for (const s of report.stems) {
    const n = s.tally.hits + s.tally.misses;
    judged += n;
    weighted += n * levels[s.stem];
  }
  const typical = typicalTargets(song);
  const participation = typical > 0 ? Math.min(1, judged / typical) : 0;
  const level = judged > 0 ? weighted / judged : 0;

  const enough = participation >= FULL_PARTICIPATION && report.totalHits >= MIN_LAMP_HITS;
  const clean = report.totalMissed === 0 && report.overstrums === 0;
  let lamp: Lamp = 'none';
  if (enough && clean) lamp = report.pocket === report.totalHits ? 'ap' : 'fc';
  else if (report.accuracy >= GRADE_AT.C && participation >= 0.5) lamp = 'clear';

  // Very short charts are easier to get a perfect run on, so they weigh less.
  const length = clamp(0.5 + duration / 180, 0.6, 1);
  const rating = Math.round(level * quality(report.accuracy) * participation * length * 10);

  return { grade: gradeFor(report.accuracy, participation), lamp, participation, level, rating };
}

export const bestGrade = (a: Grade | undefined, b: Grade): Grade =>
  a && GRADE_ORDER.indexOf(a) > GRADE_ORDER.indexOf(b) ? a : b;
export const bestLamp = (a: Lamp | undefined, b: Lamp): Lamp =>
  a && LAMP_ORDER.indexOf(a) > LAMP_ORDER.indexOf(b) ? a : b;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The smallest concrete thing standing between this run and the next mark. */
export function nextTarget(report: RunReport, run: RunGrade, typical: number): string | null {
  const judged = report.pocket + report.tight + report.early + report.late + report.totalMissed;
  if (judged === 0) return null;

  if (run.participation < FULL_PARTICIPATION && report.accuracy >= GRADE_AT.A) {
    const short = Math.max(1, Math.ceil(typical * FULL_PARTICIPATION - judged));
    return `S is locked until you play more: about ${plural(short, 'more note')} (try a busier part).`;
  }

  const next = GRADE_ORDER[GRADE_ORDER.indexOf(run.grade) + 1];
  if (next) {
    const earned =
      report.pocket * TIMING_WEIGHT.pocket +
      report.tight * TIMING_WEIGHT.tight +
      (report.early + report.late) * TIMING_WEIGHT.loose;
    const deficit = GRADE_AT[next] * judged - earned;
    if (deficit <= 0) return null;
    const loose = report.early + report.late;
    const fromLoose = Math.ceil(deficit / (TIMING_WEIGHT.pocket - TIMING_WEIGHT.loose) - 1e-9);
    const fromMisses = Math.ceil(deficit - 1e-9);
    const options: string[] = [];
    if (fromMisses <= report.totalMissed) options.push(`catch ${fromMisses} of your misses`);
    if (fromLoose <= loose) options.push(`turn ${fromLoose} Early/Late into Pocket`);
    if (options.length === 0) {
      return `Next grade ${next}: ${Math.round(GRADE_AT[next] * 100)}% accuracy. Drill your weak spot.`;
    }
    return `${next} is close: ${options.join(', or ')}.`;
  }

  if (run.lamp !== 'fc' && run.lamp !== 'ap') {
    const slips = report.totalMissed + report.overstrums;
    return slips > 0 ? `SS done. Now full combo it: remove ${plural(slips, 'slip')}.` : null;
  }
  if (run.lamp === 'fc') {
    const off = report.totalHits - report.pocket;
    return `All Pocket is ${plural(off, 'hit')} away.`;
  }
  return 'Perfect run. Try a harder part for more rating.';
}

/* ------------------------------ player rating ----------------------------- */

const RATING_SONGS = 20;
const RATING_DECAY = 0.92;

/** Best plays count most, every further song still adds a little. */
export function playerRating(ratings: ReadonlyArray<number | undefined>): number {
  const top = ratings
    .filter((r): r is number => typeof r === 'number' && r > 0)
    .sort((a, b) => b - a)
    .slice(0, RATING_SONGS);
  return Math.round(top.reduce((sum, r, i) => sum + r * RATING_DECAY ** i, 0));
}

export const RANKS: ReadonlyArray<{ at: number; name: string }> = [
  { at: 0, name: 'Rookie' },
  { at: 60, name: 'Garage Band' },
  { at: 150, name: 'Club Act' },
  { at: 300, name: 'Support Slot' },
  { at: 500, name: 'Headliner' },
  { at: 750, name: 'Touring Pro' },
  { at: 1000, name: 'Legend' },
];

export function rankFor(rating: number): { name: string; next: { at: number; name: string } | null } {
  let i = 0;
  while (i + 1 < RANKS.length && rating >= RANKS[i + 1].at) i += 1;
  return { name: RANKS[i].name, next: RANKS[i + 1] ?? null };
}
