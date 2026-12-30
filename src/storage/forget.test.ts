import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { chartSignature, recordFor, recordKey } from '../game/meta/records';
import type { AnalysisJson } from '../game/charting';
import { DEMO_SONGS } from '../game/demoSongs';
import { bundleArrangements } from '../game/tierEvents';
import { seededChart } from '../game/tierFixture';
import type { HighwaySong } from '../game/types';
import type { SongRecord } from '../model/records';
import { createFakeIndexedDb } from './fakeIndexedDb';
import { forgetBests, forgetSong } from './forget';
import { songIdOf, songKey, songKeys } from './keys';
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
  const keys = [...songKeys('gone'), ...songKeys('kept')];
  data.set('stemline-records-v1', JSON.stringify(Object.fromEntries(keys.map((k) => [k, record('1.0.0.0.0')]))));
  data.set('stemline-best-misses-v1', JSON.stringify(Object.fromEntries(keys.map((k) => [k, 3]))));
  data.set('stemline-tiers-v1', JSON.stringify({ chosen: { gone: 2, kept: 2 }, unlocked: { gone: 3, kept: 3 } }));
  data.set('stemline-scroll-v1', JSON.stringify({ all: null, bySong: { gone: 1.2, kept: 1.3 } }));
}

const saved = () => Object.fromEntries([...data].map(([k, v]) => [k, JSON.parse(v)]));

beforeEach(seed);

test('per-song keys: standard is the bare id, tiers add a suffix', () => {
  assert.deepEqual(songKeys('a'), ['a', 'a~t2', 'a~t3']);
  assert.equal(songKey('a', 1), 'a');
  for (const key of songKeys('imported-1-2-x~y')) assert.equal(songIdOf(key), 'imported-1-2-x~y');
});

test('forgetSong leaves nothing of a deleted song, and everything of the others', async () => {
  const bundle = (id: string) => ({ song: { ...demo.song, id }, audioBuffers: {} });
  await saveStoredTracks([bundle('gone'), bundle('kept')]);

  await forgetSong('gone');

  assert.ok(![...data.values()].some((v) => v.includes('gone')), 'a per-song entry was left behind');
  assert.deepEqual(Object.keys(loadRecords()), songKeys('kept'));
  assert.deepEqual(Object.keys(loadBestMissesMap()), songKeys('kept'));
  assert.deepEqual(saved()['stemline-tiers-v1'], { chosen: { kept: 2 }, unlocked: { kept: 3 } });
  assert.deepEqual(saved()['stemline-scroll-v1'], { all: null, bySong: { kept: 1.3 } });
  assert.deepEqual((await loadStoredTracks()).map((b) => b.song.id), ['kept']);
});

test('forgetBests clears scores only: unlocks, picks, speed and the track stay', async () => {
  await saveStoredTracks([{ song: { ...demo.song, id: 'gone' }, audioBuffers: {} }]);
  const before = saved();

  forgetBests('gone');

  assert.deepEqual(Object.keys(loadRecords()), songKeys('kept'));
  assert.deepEqual(Object.keys(loadBestMissesMap()), songKeys('kept'));
  assert.deepEqual(saved()['stemline-tiers-v1'], before['stemline-tiers-v1']);
  assert.deepEqual(saved()['stemline-scroll-v1'], before['stemline-scroll-v1']);
  assert.ok((await loadStoredTracks()).some((b) => b.song.id === 'gone'));
});

test('tidying noise out of a chart carries the records of every tier over', () => {
  // A chart dense enough to have harder tiers, with the transcription behind them.
  const { song, events } = seededChart(1, 120, 4);
  const full = { song, audioBuffers: {}, analysis: { events } as unknown as AnalysisJson };
  // As trimming noise does: the same song, without its first notes.
  const drop = (s: HighwaySong): HighwaySong => ({
    ...s,
    stems: Object.fromEntries(
      Object.entries(s.stems).map(([stem, notes]) => [stem, notes.filter((n) => n.spotTime >= 8)])
    ) as HighwaySong['stems'],
  });
  const tidied = { ...full, song: drop(song) };
  const before = bundleArrangements(full);
  const after = bundleArrangements(tidied);
  const tiers = before.available.filter((t) => after.available.includes(t));
  assert.ok(tiers.length > 1, 'the fixture needs a harder tier for this test');
  data.set(
    'stemline-records-v1',
    JSON.stringify(
      Object.fromEntries(tiers.map((t) => [recordKey(before.songs[t]!), record(chartSignature(before.songs[t]!))]))
    )
  );

  migrateRecords(full, tidied);

  for (const tier of tiers) assert.ok(recordFor(loadRecords(), after.songs[tier]!), `tier ${tier} lost its record`);
});
