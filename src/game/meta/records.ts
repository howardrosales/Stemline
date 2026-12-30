/** Rules for per-song records: what a run changes, and which record applies. */
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import { RECORD_COVERAGE, RunReport } from '../scoring/report';
import { PACE_STEP_SEC } from '../scoring/scorer';
import { songIdOf, songKey } from '../../storage/keys';
import type { LastRun, SongRecord } from '../../model/records';
import { RunGrade, bestGrade, bestLamp, playerRating } from './grade';
import { mergeWeakSpots } from './practice';

export type RecordsMap = Record<string, SongRecord>;

export function chartSignature(song: HighwaySong): string {
  return SPATIAL_STEM_ORDER.map((s) => song.stems[s].length).join('.');
}

/** Each tier keeps its own bests. */
export function recordKey(song: Pick<HighwaySong, 'id' | 'tier'>): string {
  return songKey(song.id, song.tier);
}

/** Each song's best rating across its tiers, so one song never counts twice. */
export function songRatings(records: RecordsMap): number[] {
  const best = new Map<string, number>();
  for (const [key, record] of Object.entries(records)) {
    const id = songIdOf(key);
    best.set(id, Math.max(best.get(id) ?? 0, record.rating ?? 0));
  }
  return [...best.values()];
}

export const ratingOf = (records: RecordsMap) => playerRating(songRatings(records));

export interface BestMissesResult {
  best: number;
  previousBest: number | null;
  isNewBest: boolean;
}

/** How a completed run's missed count stands against the fewest so far. */
export function compareMisses(previousBest: number | null, missed: number): BestMissesResult {
  const clean = Math.max(0, Math.floor(Number.isFinite(missed) ? missed : 0));
  const isNewBest = previousBest === null || clean < previousBest;
  return { best: isNewBest ? clean : previousBest, previousBest, isNewBest };
}

/** The record for this exact chart, if there is one. */
export function recordFor(records: RecordsMap, song: HighwaySong): SongRecord | null {
  const rec = records[recordKey(song)];
  return rec && rec.chart === chartSignature(song) ? rec : null;
}

function summarise(report: RunReport, at: number): LastRun {
  return {
    at,
    score: report.score,
    accuracy: report.accuracy,
    bestStreak: report.bestStreak,
    maxLayers: report.maxLayers,
    missed: report.totalMissed,
    overstrums: report.overstrums,
    pocket: report.pocket,
    tight: report.tight,
    early: report.early,
    late: report.late,
    avgOffsetMs: report.avgOffsetMs,
    style: report.identity.title,
    stems: report.stems.map((s) => ({
      stem: s.stem,
      accuracy: s.accuracy,
      notesHit: s.tally.notesHit,
      chartNotes: s.tally.chartNotes,
    })),
  };
}

/** The record after a completed run. `previous` is the one that stood before it. */
export function mergeRun(
  song: HighwaySong,
  previous: SongRecord | null,
  report: RunReport,
  run?: RunGrade,
  at: number = Date.now()
): SongRecord {
  const isBest = !previous || report.score > previous.bestScore;

  const mastered = new Set<StemId>(previous?.mastered ?? []);
  const stemAccuracy = { ...previous?.stemAccuracy };
  for (const s of report.stems) {
    if (s.mastered) mastered.add(s.stem);
    if (s.accuracy !== null && s.coverage >= RECORD_COVERAGE) {
      stemAccuracy[s.stem] = Math.max(stemAccuracy[s.stem] ?? 0, s.accuracy);
    }
  }

  return {
    chart: chartSignature(song),
    plays: (previous?.plays ?? 0) + 1,
    bestScore: isBest ? report.score : previous.bestScore,
    // Accuracy on a handful of notes is not a record worth keeping.
    bestAccuracy:
      report.totalHits >= 20
        ? Math.max(previous?.bestAccuracy ?? 0, report.accuracy)
        : (previous?.bestAccuracy ?? 0),
    bestStreak: Math.max(previous?.bestStreak ?? 0, report.bestStreak),
    bestLayers: Math.max(previous?.bestLayers ?? 0, report.maxLayers),
    pace: isBest ? report.pace : previous.pace,
    mastered: SPATIAL_STEM_ORDER.filter((s) => mastered.has(s)),
    stemAccuracy,
    recent: [...(previous?.recent ?? []), report.score].slice(-8),
    feats: [...new Set([...(previous?.feats ?? []), ...report.feats.map((f) => f.name)])],
    last: summarise(report, at),
    grade: run ? bestGrade(previous?.grade, run.grade) : previous?.grade,
    lamp: run ? bestLamp(previous?.lamp, run.lamp) : previous?.lamp,
    rating: run ? Math.max(previous?.rating ?? 0, run.rating) : previous?.rating,
    weak: mergeWeakSpots(song, Array.isArray(previous?.weak) ? previous.weak : [], report.targets ?? []),
  };
}

/** Score the best run had at `time`, interpolated between samples. */
export function paceAt(pace: readonly number[], time: number): number | null {
  if (pace.length === 0 || time <= 0) return null;
  const x = time / PACE_STEP_SEC - 1; // pace[i] is the score at (i + 1) * step
  if (x < 0) return Math.round(pace[0] * (x + 1));
  const i = Math.floor(x);
  if (i >= pace.length - 1) return pace[pace.length - 1];
  return Math.round(pace[i] + (pace[i + 1] - pace[i]) * (x - i));
}
