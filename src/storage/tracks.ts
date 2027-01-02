/** The player's own songs: chart and audio, kept in IndexedDB. */
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../game/types';
import { BACKING_IDS, RealStemSongBundle, AudioSourceData, BackingTracks } from '../model/bundle';
import { playableOnly, songWithoutRetiredStem } from '../model/retiredStem';
import { createSlicer } from '../background/pacing';
import type { AnalysisJson } from '../game/charting';
import { STORAGE_KEYS } from './keys';

const DB_NAME = STORAGE_KEYS.libraryDb;
const DB_VERSION = 1;
const STORE_NAME = STORAGE_KEYS.trackStore;

export interface StoredTrackRecord {
  id: string;
  createdAt: number;
  song: HighwaySong;
  audioBuffers: Partial<Record<StemId, Blob>>;
  backingTracks?: BackingTracks<Blob>;
  analysis?: AnalysisJson;
}

/** As saved by earlier versions: vocals on their own, and "other" among the stems. */
interface LegacyTrackFields {
  backingAudio?: Blob;
  audioBuffers: { other?: Blob };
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

/** Reads a saved record, moving what earlier versions filed elsewhere into place. */
function toBundle(rec: StoredTrackRecord): RealStemSongBundle {
  const legacy = rec as unknown as LegacyTrackFields;
  const { other, ...audioBuffers } = legacy.audioBuffers as StoredTrackRecord['audioBuffers'] & { other?: Blob };
  const backing: BackingTracks = {
    ...rec.backingTracks,
    ...(other ? { other } : {}),
    ...(legacy.backingAudio ? { vocals: legacy.backingAudio } : {}),
  };
  return {
    song: songWithoutRetiredStem(rec.song),
    audioBuffers,
    backingTracks: Object.keys(backing).length ? backing : undefined,
    analysis: rec.analysis && playableOnly(rec.analysis),
  };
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

    return valid.map(toBundle);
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
export async function saveStoredTracks(
  bundles: RealStemSongBundle[],
  /**
   * List position of the first bundle (higher sorts first). A batch saved one
   * song at a time passes a falling number so it keeps its order after a reload.
   */
  firstCreatedAt = Date.now() * 1000
): Promise<void> {
  if (bundles.length === 0) return;

  // Materialize Blobs BEFORE opening the IDB transaction to avoid auto-commit while awaiting.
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
    const backingTracks: BackingTracks<Blob> = {};
    for (const id of BACKING_IDS) {
      const src = bundle.backingTracks?.[id];
      if (!src) continue;
      backingTracks[id] = await toStandaloneBlob(src);
      await pause();
    }

    records.push({
      id: bundle.song.id,
      createdAt: firstCreatedAt - idx,
      song: bundle.song,
      audioBuffers,
      backingTracks: Object.keys(backingTracks).length ? backingTracks : undefined,
      analysis: bundle.analysis,
    });
  }

  const db = await openLibraryDb();
  // Rejects, so the import never reports a track as saved when it was not.
  if (!db) throw new Error('Storage unavailable');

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
