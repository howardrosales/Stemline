import { HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from '../game/types';
import { RealStemSongBundle } from './stemSynth';
import { AudioSourceData } from './zipLoader';
import { createSlicer } from '../background/pacing';
import type { AnalysisJson } from '../game/charting';

const DB_NAME = 'stemline-library-v1';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';
const PREFS_STORAGE_KEY = 'stemline-prefs-v1';
const BEST_MISSES_STORAGE_KEY = 'stemline-best-misses-v1';

export interface StoredTrackRecord {
  id: string;
  createdAt: number;
  song: HighwaySong;
  audioBuffers: Partial<Record<StemId, Blob>>;
  backingAudio?: Blob;
  analysis?: AnalysisJson;
}

export interface UserPrefs {
  scrollSpeed: number;
  laneCount: LaneCount;
  lastSongId?: string;
  /** Timing calibration in ms. Positive = taps arrive late. */
  inputOffsetMs?: number;
  /** true = draw and judge against what is heard, not the raw audio clock. */
  latencySync?: boolean;
  /** false = calm, static venue backgrounds. */
  venueMotion?: boolean;
  /** false = one steady scroll speed, with no section speed-up. */
  sectionFlow?: boolean;
}

const DEFAULT_PREFS: UserPrefs = {
  scrollSpeed: 0.8,
  laneCount: 4,
};

function clampScrollSpeed(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_PREFS.scrollSpeed;
  return Math.min(2.2, Math.max(0.6, Math.round(v * 10) / 10));
}

export function clampInputOffsetMs(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.min(150, Math.max(-150, Math.round(v / 5) * 5));
}

/** Optional settings are only present once the player has changed them. */
function optionalPrefs(p: Partial<UserPrefs>): Partial<UserPrefs> {
  const out: Partial<UserPrefs> = {};
  if (p.inputOffsetMs !== undefined) out.inputOffsetMs = clampInputOffsetMs(p.inputOffsetMs);
  if (typeof p.latencySync === 'boolean') out.latencySync = p.latencySync;
  if (typeof p.venueMotion === 'boolean') out.venueMotion = p.venueMotion;
  if (typeof p.sectionFlow === 'boolean') out.sectionFlow = p.sectionFlow;
  return out;
}

function sanitizeLaneCount(v: unknown): LaneCount {
  return v === 5 ? 5 : 4;
}

export function loadUserPrefs(): UserPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      scrollSpeed: clampScrollSpeed(parsed.scrollSpeed),
      laneCount: sanitizeLaneCount(parsed.laneCount),
      lastSongId: typeof parsed.lastSongId === 'string' ? parsed.lastSongId : undefined,
      ...optionalPrefs(parsed),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveUserPrefs(patch: Partial<UserPrefs>): void {
  if (typeof window === 'undefined') return;
  try {
    const current = loadUserPrefs();
    const next: UserPrefs = {
      scrollSpeed: patch.scrollSpeed !== undefined ? clampScrollSpeed(patch.scrollSpeed) : current.scrollSpeed,
      laneCount: patch.laneCount !== undefined ? sanitizeLaneCount(patch.laneCount) : current.laneCount,
      lastSongId: patch.lastSongId !== undefined ? patch.lastSongId : current.lastSongId,
      ...optionalPrefs({ ...current, ...patch }),
    };
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage unavailability (private mode / quota)
  }
}

export interface BestMissesResult {
  best: number;
  previousBest: number | null;
  isNewBest: boolean;
}

export function loadBestMissesMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(BEST_MISSES_STORAGE_KEY);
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
export function saveBestMisses(songId: string, missed: number): BestMissesResult {
  const cleanMissed = Math.max(0, Math.floor(Number.isFinite(missed) ? missed : 0));
  const map = loadBestMissesMap();
  const prev = Object.prototype.hasOwnProperty.call(map, songId) ? map[songId] : null;
  const isNewBest = prev === null || cleanMissed < prev;
  const best = isNewBest ? cleanMissed : prev;

  if (typeof window !== 'undefined' && isNewBest) {
    try {
      map[songId] = best;
      window.localStorage.setItem(BEST_MISSES_STORAGE_KEY, JSON.stringify(map));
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
    const keys = [songId, `${songId}~t2`, `${songId}~t3`].filter((k) =>
      Object.prototype.hasOwnProperty.call(map, k)
    );
    if (keys.length === 0) return;
    for (const key of keys) delete map[key];
    window.localStorage.setItem(BEST_MISSES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage unavailability
  }
}

async function toStandaloneBlob(src: AudioSourceData): Promise<Blob> {
  if (src instanceof ArrayBuffer) {
    return new Blob([src], { type: 'audio/wav' });
  }
  const buf = await src.arrayBuffer();
  return new Blob([buf], { type: src.type || 'audio/wav' });
}

function openLibraryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function isValidRecord(rec: unknown): rec is StoredTrackRecord {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Partial<StoredTrackRecord>;
  return Boolean(
    typeof r.id === 'string' &&
      r.id.length > 0 &&
      r.song &&
      typeof r.song.title === 'string' &&
      r.song.stems &&
      r.audioBuffers &&
      typeof r.audioBuffers === 'object'
  );
}

/**
 * Loads all user-uploaded song bundles persisted in IndexedDB, newest batch first
 * (preserving within-batch order). Returns [] cleanly if IndexedDB is unavailable.
 */
export async function loadStoredTracks(): Promise<RealStemSongBundle[]> {
  const db = await openLibraryDb();
  if (!db) return [];

  try {
    const records = await new Promise<StoredTrackRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });

    const valid = records.filter(isValidRecord);
    valid.sort((a, b) => b.createdAt - a.createdAt);

    return valid.map((rec) => ({
      song: rec.song,
      audioBuffers: rec.audioBuffers,
      backingAudio: rec.backingAudio,
      analysis: rec.analysis,
    }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}

/**
 * Materializes each uploaded bundle's audio sources into self-contained Blobs first,
 * then writes all records atomically into IndexedDB so tracks remain playable across reloads.
 */
export async function saveStoredTracks(bundles: RealStemSongBundle[]): Promise<void> {
  if (bundles.length === 0) return;

  // Materialize Blobs BEFORE opening the IDB transaction to avoid auto-commit while awaiting.
  const baseTime = Date.now() * 1000;
  // One file at a time, with the page given a turn: an import may finish mid-run.
  const pause = createSlicer();
  const records: StoredTrackRecord[] = [];
  for (const [idx, bundle] of bundles.entries()) {
    const audioBuffers: Partial<Record<StemId, Blob>> = {};
    for (const stem of SPATIAL_STEM_ORDER) {
      const src = bundle.audioBuffers[stem];
      if (!src) continue;
      audioBuffers[stem] = await toStandaloneBlob(src);
      await pause();
    }
    const backingAudio = bundle.backingAudio ? await toStandaloneBlob(bundle.backingAudio) : undefined;

    records.push({
      id: bundle.song.id,
      createdAt: baseTime - idx,
      song: bundle.song,
      audioBuffers,
      backingAudio,
      analysis: bundle.analysis,
    });
  }

  const db = await openLibraryDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Storage write aborted'));
    });
  } finally {
    db.close();
  }
}

/**
 * Deletes a single persisted user track by its song ID.
 */
export async function deleteStoredTrack(songId: string): Promise<void> {
  const db = await openLibraryDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(songId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Storage delete aborted'));
    });
  } finally {
    db.close();
  }
}

/**
 * Replaces the chart of one saved track, leaving its audio and list position alone.
 * A track deleted in the meantime stays deleted.
 */
export async function updateStoredSong(song: HighwaySong): Promise<void> {
  const db = await openLibraryDb();
  if (!db) return;

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(song.id);
      req.onsuccess = () => {
        if (req.result) store.put({ ...req.result, song });
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('Storage write aborted'));
    });
  } finally {
    db.close();
  }
}
