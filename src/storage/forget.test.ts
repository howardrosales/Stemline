import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { chartSignature, recordFor, recordKey } from '../game/meta/records';
import { DEMO_SONGS } from '../game/demoSongs';
import type { HighwaySong } from '../game/types';
import type { SongRecord } from '../model/records';
import { createFakeIndexedDb } from './fakeIndexedDb';
import { forgetBests, forgetSong } from './forget';
import { songIdOf, songKey } from './keys';
import { loadBestMissesMap, loadRecords, migrateRecords } from './records';
import { loadStoredTracks, saveStoredTracks } from './tracks';

const data = new Map<string, string>();
const fake = createFakeIndexedDb();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
  },
  indexedDB: fake.indexedDB,
});

const demo = DEMO_SONGS[0];

function record(chart: string): SongRecord {
  return {
    chart,
    plays: 1,
    bestScore: 100,
    bestAccuracy: 0.9,
    bestStreak: 5,
    bestLayers: 1,
    pace: [],
    mastered: [],
    stemAccuracy: {},
    recent: [100],
    feats: [],
  } as unknown as SongRecord;
}

/** Everything the game saves per song, for two songs, under the real key strings. */
function seed() {
  data.clear();
  const keys = [songKey('gone'), songKey('kept')];
  data.set('stemline-records-v1', JSON.stringify(Object.fromEntries(keys.map((k) => [k, record('1.0.0.0')]))));
  data.set('stemline-best-misses-v1', JSON.stringify(Object.fromEntries(keys.map((k) => [k, 3]))));
  data.set('stemline-scroll-v1', JSON.stringify({ all: null, bySong: { gone: 1.2, kept: 1.3 } }));
}

const saved = () => Object.fromEntries([...data].map(([k, v]) => [k, JSON.parse(v)]));

beforeEach(seed);

test('per-song key is the bare id', () => {
  assert.equal(songKey('a'), 'a');
  assert.equal(songIdOf('imported-1-2-xy'), 'imported-1-2-xy');
});

test('forgetSong leaves nothing of a deleted song, and everything of the others', async () => {
  const bundle = (id: string) => ({ song: { ...demo.song, id }, audioBuffers: {} });
  await saveStoredTracks([bundle('gone'), bundle('kept')]);

  await forgetSong('gone');

  assert.ok(![...data.values()].some((v) => v.includes('gone')), 'a per-song entry was left behind');
  assert.deepEqual(Object.keys(loadRecords()), ['kept']);
  assert.deepEqual(Object.keys(loadBestMissesMap()), ['kept']);
  assert.deepEqual(saved()['stemline-scroll-v1'], { all: null, bySong: { kept: 1.3 } });
  assert.deepEqual((await loadStoredTracks()).map((b) => b.song.id), ['kept']);
});

test('forgetBests clears scores only: speed and the track stay', async () => {
  await saveStoredTracks([{ song: { ...demo.song, id: 'gone' }, audioBuffers: {} }]);
  const before = saved();

  forgetBests('gone');

  assert.deepEqual(Object.keys(loadRecords()), ['kept']);
  assert.deepEqual(Object.keys(loadBestMissesMap()), ['kept']);
  assert.deepEqual(saved()['stemline-scroll-v1'], before['stemline-scroll-v1']);
  assert.ok((await loadStoredTracks()).some((b) => b.song.id === 'gone'));
});

test('tidying noise out of a chart carries its record over', () => {
  const full = { song: demo.song, audioBuffers: {} };
  const drop = (s: HighwaySong): HighwaySong => ({
    ...s,
    stems: Object.fromEntries(
      Object.entries(s.stems).map(([stem, notes]) => [stem, notes.filter((n) => n.spotTime >= 4)])
    ) as HighwaySong['stems'],
  });
  const tidied = { ...full, song: drop(demo.song) };
  data.set(
    'stemline-records-v1',
    JSON.stringify({ [recordKey(full.song)]: record(chartSignature(full.song)) })
  );

  migrateRecords(full, tidied);

  assert.ok(recordFor(loadRecords(), tidied.song));
});
