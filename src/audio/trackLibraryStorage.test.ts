import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deleteBestMisses,
  deleteStoredTrack,
  loadBestMissesMap,
  loadStoredTracks,
  loadUserPrefs,
  saveBestMisses,
  saveStoredTracks,
  saveUserPrefs,
} from './trackLibraryStorage';
import type { RealStemSongBundle } from '../model/bundle';
import { HighwaySong } from '../game/types';

function makeSong(id: string, title: string): HighwaySong {
  return {
    id,
    title,
    bpm: 124,
    duration: 12,
    nativeLaneCount: 5,
    beats: [0, 0.5, 1],
    downbeats: [0],
    sections: [{ start: 0, end: 12, label: 'verse' }],
    stems: {
      drums: [{ id: `${id}-d1`, stem: 'drums', spotTime: 0.5, lane: 0, type: 'tap', length: 0 }],
      bass: [],
      guitar: [],
      piano: [],
      other: [],
    },
  };
}

function createFakeIndexedDb() {
  const storeMap = new Map<string, unknown>();

  const makeReq = () => {
    const req: {
      result?: unknown;
      error?: unknown;
      onsuccess: null | (() => void);
      onerror: null | (() => void);
    } = {
      onsuccess: null,
      onerror: null,
    };
    return req;
  };

  const fakeDb = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({ createIndex: () => {} }),
    close: () => {},
    transaction: (_name: string, _mode: string) => {
      const tx: {
        oncomplete: null | (() => void);
        onerror: null | (() => void);
        onabort: null | (() => void);
        error?: unknown;
        objectStore: () => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          getAll: () => {
            const req = makeReq();
            queueMicrotask(() => {
              req.result = Array.from(storeMap.values());
              req.onsuccess?.();
            });
            return req;
          },
          put: (rec: { id: string }) => {
            storeMap.set(rec.id, rec);
          },
          delete: (id: string) => {
            storeMap.delete(id);
          },
        }),
      };
      queueMicrotask(() => {
        tx.oncomplete?.();
      });
      return tx;
    },
  };

  return {
    storeMap,
    indexedDB: {
      open: () => {
        const req: {
          result?: unknown;
          onsuccess: null | (() => void);
          onerror: null | (() => void);
          onupgradeneeded: null | (() => void);
          onblocked: null | (() => void);
        } = {
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          req.result = fakeDb;
          req.onsuccess?.();
        });
        return req;
      },
    },
  };
}

test('saveStoredTracks persists Blobs, preserves batch order, and deleteStoredTrack removes one', async () => {
  const prevIdb = (globalThis as { indexedDB?: unknown }).indexedDB;
  const fake = createFakeIndexedDb();
  (globalThis as { indexedDB?: unknown }).indexedDB = fake.indexedDB;

  try {
    const b1: RealStemSongBundle = {
      song: makeSong('track-1', 'Alpha'),
      audioBuffers: { drums: new Uint8Array([1, 2, 3, 4]).buffer },
    };
    const b2: RealStemSongBundle = {
      song: makeSong('track-2', 'Beta'),
      audioBuffers: { drums: new Blob([new Uint8Array([5, 6, 7, 8])]) },
      backingAudio: new Uint8Array([9, 10]).buffer,
    };

    await saveStoredTracks([b1, b2]);
    const loaded = await loadStoredTracks();
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].song.title, 'Alpha');
    assert.equal(loaded[1].song.title, 'Beta');
    assert.ok(loaded[0].audioBuffers.drums instanceof Blob);
    assert.ok(loaded[1].backingAudio instanceof Blob);

    await deleteStoredTrack('track-1');
    const afterDelete = await loadStoredTracks();
    assert.equal(afterDelete.length, 1);
    assert.equal(afterDelete[0].song.id, 'track-2');
  } finally {
    (globalThis as { indexedDB?: unknown }).indexedDB = prevIdb;
  }
});

test('loadUserPrefs and saveUserPrefs clamp scrollSpeed and sanitize laneCount', () => {
  const storage = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
    },
  };

  try {
    assert.deepEqual(loadUserPrefs(), {
      scrollSpeed: 0.8,
      laneCount: 4,
    });

    saveUserPrefs({ scrollSpeed: 9.9, laneCount: 5, lastSongId: 'track-2' });
    assert.deepEqual(loadUserPrefs(), {
      scrollSpeed: 2.2,
      laneCount: 5,
      lastSongId: 'track-2',
    });
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

test('saveBestMisses tracks lowest missed count per song and deleteBestMisses removes it', () => {
  const storage = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, v);
      },
    },
  };

  try {
    const r1 = saveBestMisses('song-a', 5);
    assert.deepEqual(r1, { best: 5, previousBest: null, isNewBest: true });

    const r2 = saveBestMisses('song-a', 8);
    assert.deepEqual(r2, { best: 5, previousBest: 5, isNewBest: false });

    const r3 = saveBestMisses('song-a', 2);
    assert.deepEqual(r3, { best: 2, previousBest: 5, isNewBest: true });

    assert.deepEqual(loadBestMissesMap(), { 'song-a': 2 });

    deleteBestMisses('song-a');
    assert.deepEqual(loadBestMissesMap(), {});
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});

