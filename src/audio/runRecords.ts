/** Per-song records kept in localStorage: best score, pace to race, stem mastery. */
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../game/types';
import { RECORD_COVERAGE, RunReport } from '../game/scoring/report';
import { PACE_STEP_SEC } from '../game/scoring/scorer';
import { Grade, Lamp, RunGrade, bestGrade, bestLamp } from '../game/meta/grade';
import { DrillSpot, SavedSpot, markDrilled, mergeWeakSpots } from '../game/meta/practice';

const KEY = 'stemline-records-v1';

/** The latest completed run, trimmed to what the song menu can show. */
export interface LastRun {
  at: number;
  score: number;
  accuracy: number;
  bestStreak: number;
  maxLayers: number;
  missed: number;
  overstrums: number;
  pocket: number;
  tight: number;
  early: number;
  late: number;
  avgOffsetMs: number | null;
  style: string;
  stems: Array<{ stem: StemId; accuracy: number | null; notesHit: number; chartNotes: number }>;
}

export interface SongRecord {
  /** Note counts per stem; a re-charted song starts a fresh record. */
  chart: string;
  plays: number;
  bestScore: number;
  bestAccuracy: number;
  bestStreak: number;
  bestLayers: number;
  pace: number[];
  mastered: StemId[];
  stemAccuracy: Partial<Record<StemId, number>>;
  recent: number[];
  /** Every feat earned on this chart. Missing on records saved before feats were kept. */
  feats?: string[];
  last?: LastRun;
  /** Best grade, lamp and rating. Missing until a run is finished after grades arrived. */
  grade?: Grade;
  lamp?: Lamp;
  rating?: number;
  /**
   * Where finished runs struggled, for drilling later. Missing on records saved
   * before spots were kept; empty when nothing is weak.
   */
  weak?: SavedSpot[];
}

export type RecordsMap = Record<string, SongRecord>;

export function chartSignature(song: HighwaySong): string {
  return SPATIAL_STEM_ORDER.map((s) => song.stems[s].length).join('.');
}

export function loadRecords(): RecordsMap {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: RecordsMap = {};
    for (const [id, rec] of Object.entries(parsed as RecordsMap)) {
      if (
        rec &&
        typeof rec.chart === 'string' &&
        Number.isFinite(rec.bestScore) &&
        Array.isArray(rec.pace) &&
        Array.isArray(rec.mastered) &&
        Array.isArray(rec.recent) &&
        rec.stemAccuracy
      ) {
        out[id] = rec;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeRecords(map: RecordsMap): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(map));
  } catch {
    // Storage unavailable (private mode / quota): records just do not persist.
  }
}

/**
 * Each tier keeps its own bests. Standard uses the song id, so records made
 * before tiers existed are exactly where they were.
 */
export function recordKey(song: Pick<HighwaySong, 'id' | 'tier'>): string {
  return song.tier ? `${song.id}~t${song.tier}` : song.id;
}

/** Every key a song may have saved something under. */
export const recordKeys = (songId: string): string[] => [songId, `${songId}~t2`, `${songId}~t3`];

/** Each song's best rating across its tiers, so one song never counts twice. */
export function songRatings(records: RecordsMap): number[] {
  const best = new Map<string, number>();
  for (const [key, record] of Object.entries(records)) {
    const id = key.replace(/~t[23]$/, '');
    best.set(id, Math.max(best.get(id) ?? 0, record.rating ?? 0));
  }
  return [...best.values()];
}

/** The record for this exact chart, if there is one. */
export function recordFor(records: RecordsMap, song: HighwaySong): SongRecord | null {
  const rec = records[recordKey(song)];
  return rec && rec.chart === chartSignature(song) ? rec : null;
}

function summarise(report: RunReport): LastRun {
  return {
    at: Date.now(),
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

/** Saves a completed run. `previous` is the record as it stood before this run. */
export function commitRun(
  song: HighwaySong,
  report: RunReport,
  run?: RunGrade
): { previous: SongRecord | null; record: SongRecord } {
  const records = loadRecords();
  const previous = recordFor(records, song);
  const isBest = !previous || report.score > previous.bestScore;

  const mastered = new Set<StemId>(previous?.mastered ?? []);
  const stemAccuracy = { ...previous?.stemAccuracy };
  for (const s of report.stems) {
    if (s.mastered) mastered.add(s.stem);
    if (s.accuracy !== null && s.coverage >= RECORD_COVERAGE) {
      stemAccuracy[s.stem] = Math.max(stemAccuracy[s.stem] ?? 0, s.accuracy);
    }
  }

  const record: SongRecord = {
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
    last: summarise(report),
    grade: run ? bestGrade(previous?.grade, run.grade) : previous?.grade,
    lamp: run ? bestLamp(previous?.lamp, run.lamp) : previous?.lamp,
    rating: run ? Math.max(previous?.rating ?? 0, run.rating) : previous?.rating,
    weak: mergeWeakSpots(song, Array.isArray(previous?.weak) ? previous.weak : [], report.targets ?? []),
  };
  records[recordKey(song)] = record;
  writeRecords(records);
  return { previous, record };
}

/**
 * A drill cleared at full speed ticks its weak spot off. Nothing else about the
 * record changes: drills are never scored.
 */
export function commitDrillCleared(song: HighwaySong, spot: DrillSpot): boolean {
  const records = loadRecords();
  const record = recordFor(records, song);
  if (!record || !Array.isArray(record.weak)) return false;
  const weak = markDrilled(song, record.weak, spot);
  if (!weak) return false;
  records[recordKey(song)] = { ...record, weak };
  writeRecords(records);
  return true;
}

/**
 * Keeps a record alive when notes in lead-in or tail noise are removed: the
 * song is the same, so the bests carry over to the tidied chart.
 */
export function migrateRecordChart(songId: string, from: string, to: string): void {
  if (typeof window === 'undefined' || from === to) return;
  const records = loadRecords();
  if (records[songId]?.chart !== from) return;
  records[songId] = { ...records[songId], chart: to };
  writeRecords(records);
}

export function deleteRecord(songId: string): void {
  if (typeof window === 'undefined') return;
  const records = loadRecords();
  const keys = recordKeys(songId).filter((key) => records[key]);
  if (keys.length === 0) return;
  for (const key of keys) delete records[key];
  writeRecords(records);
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
