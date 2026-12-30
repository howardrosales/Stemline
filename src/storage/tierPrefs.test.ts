import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  },
};

import { applyUnlock, chooseTier, forgetSongTier, playTier, unlockedTier } from '../game/meta/tierPrefs';
import { loadTierPrefs } from './preferences';
import { recordFor, recordKey, songRatings, RecordsMap } from '../game/meta/records';
import { deleteRecord, loadRecords } from './records';

const good = { accuracy: 0.9, participation: 0.9, hits: 100 };
const record = (rating: number) => ({
  chart: '1.0.0.0.0', plays: 1, bestScore: 10, bestAccuracy: 1, bestStreak: 1, bestLayers: 0,
  pace: [], mastered: [], stemAccuracy: {}, recent: [], rating,
});

test('tiers open one at a time, only for a good full run on the tier below', () => {
  let prefs = loadTierPrefs({});
  const all = [1, 2, 3] as const;
  for (const weak of [{ ...good, accuracy: 0.85 }, { ...good, participation: 0.7 }, { ...good, hits: 10 }]) {
    assert.equal(applyUnlock(prefs, 'a', 1, all, weak).opened, null);
  }
  assert.equal(applyUnlock(prefs, 'a', 1, [1], good).opened, null, 'nothing to open');
  const first = applyUnlock(prefs, 'a', 1, all, good);
  assert.equal(first.opened, 2);
  prefs = first.prefs;
  assert.equal(applyUnlock(prefs, 'a', 1, all, good).opened, null, 'Standard cannot open Virtuoso');
  assert.equal(applyUnlock(prefs, 'a', 2, all, good).opened, 3);
  assert.equal(unlockedTier(prefs, 'b'), 1, 'per song');
});

test('nothing is picked for the player, and a locked or missing tier is never played', () => {
  let prefs = loadTierPrefs({});
  prefs = { ...prefs, unlocked: { a: 2 } };
  assert.equal(playTier(prefs, 'a', [1, 2, 3]), 1);
  prefs = chooseTier(prefs, 'a', 3);
  assert.equal(playTier(prefs, 'a', [1, 2, 3]), 2);
  assert.equal(playTier(prefs, 'a', [1]), 1);
  assert.equal(unlockedTier(forgetSongTier(prefs, 'a'), 'a'), 1);
});

test('songs already at grade A open Encore once, on the first visit', () => {
  store.clear();
  const records = { a: { ...record(1), grade: 'S' }, b: { ...record(1), grade: 'B' } } as RecordsMap;
  assert.deepEqual(loadTierPrefs(records).unlocked, { a: 2 });
  assert.deepEqual(loadTierPrefs({ c: { ...record(1), grade: 'SS' } } as RecordsMap).unlocked, { a: 2 });
});

test('each tier keeps its own record, a song counts once in the rating, delete clears all', () => {
  const song = { id: 'a', stems: { drums: [{}], bass: [], guitar: [], piano: [], other: [] } } as any;
  const records = { a: record(40), 'a~t2': record(70), b: record(10) } as unknown as RecordsMap;
  store.set('stemline-records-v1', JSON.stringify(records));
  assert.equal(recordKey(song), 'a');
  assert.equal(recordFor(loadRecords(), song)?.rating, 40);
  assert.equal(recordFor(loadRecords(), { ...song, tier: 2 })?.rating, 70);
  assert.equal(recordFor(loadRecords(), { ...song, tier: 3 }), null);
  assert.deepEqual(songRatings(records).sort((x, y) => x - y), [10, 70]);
  deleteRecord('a');
  assert.deepEqual(Object.keys(loadRecords()), ['b']);
});
