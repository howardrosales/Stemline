/**
 * "Other" used to be a fifth highway. What players saved back then must still
 * load and keep its bests, and its audio must only ever be backing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateBundle } from '../../server/library/validate';
import { StemPlayer } from '../audio/engine/stemPlayer';
import { importStemlineBatch } from '../audio/bundleImport';
import { chartSongFromAudio } from '../game/charter';
import { SR } from '../game/charter/dsp';
import { CHARTER_VERSION } from '../game/charter/charterVersion';
import { DEMO_SONGS } from '../game/demoSongs';
import { getAvailableStems } from '../game/engine';
import { recordFor } from '../game/meta/records';
import { demoEvents } from '../game/tierEvents';
import { HighwaySong, SPATIAL_STEM_ORDER } from '../game/types';
import { buildShareZip, savedTrackEntry } from '../library/shareBundle';
import { unpackChart } from '../library/sharedChart';
import { createFakeIndexedDb } from '../storage/fakeIndexedDb';
import { STORAGE_KEYS } from '../storage/keys';
import { loadRecords } from '../storage/records';
import { loadStoredTracks } from '../storage/tracks';

const mp3 = new Uint8Array(64);
mp3.set([0x49, 0x44, 0x33]); // "ID3": the start of an MP3

const note = (stem: string) => ({ id: `${stem}1`, stem, spotTime: 1, lane: 0, type: 'tap', length: 0 });

/** A track exactly as the five-highway version wrote it to IndexedDB. */
const legacyTrack = {
  id: 'old',
  createdAt: 1,
  song: {
    id: 'old', title: 'Old', bpm: 120, duration: 12, nativeLaneCount: 4, charterVersion: CHARTER_VERSION,
    beats: [0, 0.5], downbeats: [0], sections: [],
    stems: { drums: [note('drums')], bass: [], guitar: [], piano: [], other: [note('other')] },
  },
  audioBuffers: { drums: new Blob([mp3]), other: new Blob([mp3]) },
  backingAudio: new Blob([mp3]),
  analysis: {
    duration: 12, bpm: 120, beats: [], downbeats: [],
    events: { drums: [{ onset: 1, class: 36 }], other: [{ onset: 1, offset: 2, pitch: 60 }] },
    engines: { other: 'harmonica-x-large' },
    stemEnergy: { other: [1] },
  },
};

async function loadLegacy() {
  const fake = createFakeIndexedDb();
  const g = globalThis as { indexedDB?: unknown };
  const before = g.indexedDB;
  g.indexedDB = fake.indexedDB;
  try {
    await new Promise<void>((resolve) => {
      const req = fake.indexedDB.open() as unknown as {
        result: IDBDatabase;
        onsuccess: () => void;
      };
      req.onsuccess = () => {
        const tx = req.result.transaction('tracks', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.objectStore('tracks').put(structuredClone(legacyTrack));
      };
    });
    return (await loadStoredTracks())[0];
  } finally {
    g.indexedDB = before;
  }
}

test('a track saved with five parts loads with four, keeping the fifth audio as backing', async () => {
  const track = await loadLegacy();
  assert.deepEqual(Object.keys(track.song.stems), [...SPATIAL_STEM_ORDER]);
  assert.deepEqual(Object.keys(track.audioBuffers), ['drums']);
  assert.deepEqual(Object.keys(track.backingTracks ?? {}).sort(), ['other', 'vocals']);
  assert.deepEqual(Object.keys(track.analysis!.events), ['drums']);
  assert.deepEqual(track.analysis!.engines, {});
  assert.deepEqual(track.analysis!.stemEnergy, {});
});

test('such a track still shares its backing audio, which the server does not count as a part', async () => {
  const track = await loadLegacy();
  const entry = savedTrackEntry(track);
  const zip = Buffer.from(await (await buildShareZip(entry, 'Old')).arrayBuffer());
  const info = await validateBundle(zip.length, async (a, b) => zip.subarray(a, b));
  assert.equal(info.stemCount, 1);
  assert.equal(info.audioRanges.length, 3);
  assert.ok(zip.includes('other.mp3') && zip.includes('vocals.mp3'));
});

test('bests earned on a five-part chart still belong to the four-part song', () => {
  const stored = {
    old: {
      chart: '1.0.0.0.7', plays: 3, bestScore: 900, bestAccuracy: 0.9, bestStreak: 40, bestLayers: 2,
      pace: [1], recent: [900], mastered: ['drums', 'other'], stemAccuracy: { drums: 0.9, other: 1 },
      weak: [{ stem: 'other', start: 0, end: 4, missed: 2, total: 4 }],
      last: {
        at: 1, score: 900, maxLayers: 2, style: 'Other loyalist',
        stems: [{ stem: 'drums' }, { stem: 'other' }],
      },
    },
  };
  const g = globalThis as { window?: unknown };
  const before = g.window;
  g.window = { localStorage: { getItem: (k: string) => (k === STORAGE_KEYS.records ? JSON.stringify(stored) : null) } };
  try {
    const song = { ...legacyTrack.song, stems: { drums: [note('drums')], bass: [], guitar: [], piano: [] } };
    const kept = recordFor(loadRecords(), song as unknown as HighwaySong)!;
    assert.equal(kept.bestScore, 900);
    assert.equal(kept.bestLayers, 1);
    assert.deepEqual(kept.mastered, ['drums']);
    assert.deepEqual(kept.stemAccuracy, { drums: 0.9 });
    assert.deepEqual(kept.weak, []);
    assert.equal(kept.last!.style, 'Session player');
    assert.deepEqual(kept.last!.stems.map((s) => s.stem), ['drums']);
  } finally {
    g.window = before;
  }
});

test('a shared chart with a fifth part is read without it', () => {
  const { nativeLaneCount, bpm, beats, downbeats, stems, charterVersion } = legacyTrack.song;
  const chart = unpackChart({ nativeLaneCount, bpm, beats, downbeats, stems, charterVersion })!;
  assert.deepEqual(Object.keys(chart.stems), [...SPATIAL_STEM_ORDER]);
});

test('backing audio is never charted, but still counts when finding where the song starts', () => {
  const tone = (from: number, to: number) => {
    const pcm = new Float32Array(SR * 20);
    for (let i = from * SR; i < to * SR; i++) {
      pcm[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR) * (i % (SR / 2) < SR / 4 ? 1 : 0.2);
    }
    return pcm;
  };
  const input = {
    pcm: { bass: tone(8, 18) }, events: {}, bpm: 120, downbeats: [], duration: 20, laneCount: 4 as const,
  };
  const alone = chartSongFromAudio(input);
  const backed = chartSongFromAudio({ ...input, backing: { other: tone(2, 18) } });
  assert.deepEqual(Object.keys(backed.stems), ['bass']);
  assert.ok(backed.bounds.start < alone.bounds.start - 3, `${backed.bounds.start} vs ${alone.bounds.start}`);
});

test('both backing tracks play, through the backing gain', () => {
  const connected: unknown[] = [];
  const ctx = {
    currentTime: 0,
    createBufferSource: () => ({ playbackRate: {}, connect: (d: unknown) => connected.push(d), start() {} }),
  };
  const mixer = { backingInput: 'backing', stemInput: (s: string) => s };
  const player = new StemPlayer();
  const buffer = { duration: 10 } as AudioBuffer;
  player.setTrack({ stems: { drums: buffer }, backing: [buffer, buffer] });
  player.start(ctx as never, mixer as never, 0, 1);
  assert.deepEqual(connected, ['drums', 'backing', 'backing']);
});

test('demo songs offer only the four parts, and keep their accompaniment', () => {
  const [full] = DEMO_SONGS;
  assert.deepEqual(getAvailableStems(full.song), [...SPATIAL_STEM_ORDER]);
  assert.ok(full.synthEvents.some((e) => e.stem === 'backing'));
  assert.ok(!('backing' in demoEvents(full.synthEvents)));
});

test('a song with nothing but backing is refused with a reason', async () => {
  const files = [
    new File([JSON.stringify({ duration: 12, events: { other: [{ onset: 1, offset: 2, pitch: 60 }] } })], 'analysis.json'),
    new File([mp3], 'other.mp3'),
    new File([mp3], 'vocals.mp3'),
  ];
  await assert.rejects(importStemlineBatch(files), /No drums, bass, guitar or piano/);
});
