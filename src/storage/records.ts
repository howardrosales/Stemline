/**
 * Reads and writes per-song bests: run records and fewest misses.
 * What a run changes is decided in game/meta/records.ts.
 */
import {
  RecordsMap,
  chartSignature,
  mergeRun,
  recordFor,
  recordKey,
} from '../game/meta/records';
import type { RunGrade } from '../game/meta/grade';
import { DrillSpot, markDrilled } from '../game/meta/practice';
import type { RunReport } from '../game/scoring/report';
import { bundleArrangements } from '../game/tierEvents';
import type { PlayableSongBundle } from '../model/bundle';
import type { HighwaySong } from '../game/types';
import type { SongRecord } from '../model/records';
import { STORAGE_KEYS, songKeys } from './keys';

export function loadRecords(): RecordsMap {
  if (typeof window === 'undefined') return {};
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEYS.records) ?? '{}') as unknown;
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
    window.localStorage.setItem(STORAGE_KEYS.records, JSON.stringify(map));
  } catch {
    // Storage unavailable (private mode / quota): records just do not persist.
  }
}

/** Saves a completed run. `previous` is the record as it stood before this run. */
export function commitRun(
  song: HighwaySong,
  report: RunReport,
  run?: RunGrade
): { previous: SongRecord | null; record: SongRecord } {
  const records = loadRecords();
  const previous = recordFor(records, song);
  const record = mergeRun(song, previous, report, run);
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

/** `before` and `after` are the same tier of the same song. */
function migrateRecordChart(before: HighwaySong, after: HighwaySong): void {
  const from = chartSignature(before);
  const to = chartSignature(after);
  if (from === to) return;
  const records = loadRecords();
  const key = recordKey(before);
  if (records[key]?.chart !== from) return;
  records[key] = { ...records[key], chart: to };
  writeRecords(records);
}

/**
 * Keeps records alive when notes in lead-in or tail noise are removed: the song
 * is the same, so the bests of every tier carry over to the tidied chart.
 */
export function migrateRecords(before: PlayableSongBundle, after: PlayableSongBundle): void {
  if (typeof window === 'undefined') return;
  migrateRecordChart(before.song, after.song);
  // Arranging the harder tiers is real work: only done if one of them has a record.
  const records = loadRecords();
  if (!songKeys(before.song.id).some((key) => key !== before.song.id && records[key])) return;
  const old = bundleArrangements(before).songs;
  const tidied = bundleArrangements(after).songs;
  for (const tier of [2, 3] as const) {
    const from = old[tier];
    const to = tidied[tier];
    if (from && to) migrateRecordChart(from, to);
  }
}

export function deleteRecord(songId: string): void {
  if (typeof window === 'undefined') return;
  const records = loadRecords();
  const keys = songKeys(songId).filter((key) => records[key]);
  if (keys.length === 0) return;
  for (const key of keys) delete records[key];
  writeRecords(records);
}

export interface BestMissesResult {
  best: number;
  previousBest: number | null;
  isNewBest: boolean;
}

export function loadBestMissesMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.bestMisses);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        out[k] = Math.floor(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Persists a completed track's missed-hit count if it beats (or sets) the personal best.
 * `key` is the song's record key, so each tier has its own.
 */
export function saveBestMisses(key: string, missed: number): BestMissesResult {
  const cleanMissed = Math.max(0, Math.floor(Number.isFinite(missed) ? missed : 0));
  const map = loadBestMissesMap();
  const prev = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  const isNewBest = prev === null || cleanMissed < prev;
  const best = isNewBest ? cleanMissed : prev;

  if (typeof window !== 'undefined' && isNewBest) {
    try {
      map[key] = best;
      window.localStorage.setItem(STORAGE_KEYS.bestMisses, JSON.stringify(map));
    } catch {
      // Ignore storage unavailability (private mode / quota)
    }
  }

  return { best, previousBest: prev, isNewBest };
}

export function deleteBestMisses(songId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const map = loadBestMissesMap();
    const keys = songKeys(songId).filter((k) => Object.prototype.hasOwnProperty.call(map, k));
    if (keys.length === 0) return;
    for (const key of keys) delete map[key];
    window.localStorage.setItem(STORAGE_KEYS.bestMisses, JSON.stringify(map));
  } catch {
    // Ignore storage unavailability
  }
}
