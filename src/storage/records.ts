/**
 * Reads and writes per-song bests: run records and fewest misses.
 * What a run changes is decided in game/meta/records.ts.
 */
import {
  BestMissesResult,
  RecordsMap,
  chartSignature,
  compareMisses,
  recordFor,
  recordKey,
} from '../game/meta/records';
import { DrillSpot, markDrilled } from '../game/meta/practice';
import type { PlayableSongBundle } from '../model/bundle';
import { recordWithoutRetiredStem } from '../model/retiredStem';
import type { HighwaySong } from '../game/types';
import type { SongRecord } from '../model/records';
import { STORAGE_KEYS } from './keys';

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
        out[id] = recordWithoutRetiredStem(rec);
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

/** Stores the record a run produced (see game/meta/runResult.ts) under its key. */
export function saveRecord(key: string, record: SongRecord): void {
  const records = loadRecords();
  records[key] = record;
  writeRecords(records);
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
 * is the same, so the bests carry over to the tidied chart.
 */
export function migrateRecords(before: PlayableSongBundle, after: PlayableSongBundle): void {
  if (typeof window === 'undefined') return;
  migrateRecordChart(before.song, after.song);
}

export function deleteRecord(songId: string): void {
  if (typeof window === 'undefined') return;
  const records = loadRecords();
  if (!records[songId]) return;
  delete records[songId];
  writeRecords(records);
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
 */
export function saveBestMisses(key: string, missed: number): BestMissesResult {
  const map = loadBestMissesMap();
  const prev = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  const result = compareMisses(prev, missed);
  const { best, isNewBest } = result;

  if (typeof window !== 'undefined' && isNewBest) {
    try {
      map[key] = best;
      window.localStorage.setItem(STORAGE_KEYS.bestMisses, JSON.stringify(map));
    } catch {
      // Ignore storage unavailability (private mode / quota)
    }
  }

  return result;
}

export function deleteBestMisses(songId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const map = loadBestMissesMap();
    if (!Object.prototype.hasOwnProperty.call(map, songId)) return;
    delete map[songId];
    window.localStorage.setItem(STORAGE_KEYS.bestMisses, JSON.stringify(map));
  } catch {
    // Ignore storage unavailability
  }
}
