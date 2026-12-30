import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { RunOutcome } from '../game/meta/runResult';
import { emptyCareer } from '../game/meta/career';
import type { SongRecord } from '../model/records';
import { loadProgress, saveRun } from './runs';

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};
beforeEach(() => store.clear());

const record: SongRecord = {
  chart: '1.0.0.0.0',
  plays: 1,
  bestScore: 500,
  bestAccuracy: 1,
  bestStreak: 20,
  bestLayers: 0,
  pace: [500],
  mastered: [],
  stemAccuracy: {},
  recent: [500],
  feats: [],
};

const outcome = (over: Partial<RunOutcome>): RunOutcome => ({
  result: {} as RunOutcome['result'],
  record: null,
  bestMisses: null,
  career: null,
  unlockedPrefs: null,
  ...over,
});

test('a run that earned nothing writes nothing', () => {
  saveRun(outcome({}));
  assert.equal(store.size, 0);
});

test('what a run earned can be read back, beside what was already there', () => {
  saveRun(outcome({ record: { key: 'old', value: record } }));
  saveRun(
    outcome({
      record: { key: 'song', value: record },
      bestMisses: { key: 'song', best: 3, previousBest: null, isNewBest: true },
      career: { ...emptyCareer(), xp: 42, runs: 1 },
    })
  );
  const saved = loadProgress();
  assert.deepEqual(Object.keys(saved.records).sort(), ['old', 'song']);
  assert.deepEqual(saved.records.song, record);
  assert.deepEqual(saved.bestMisses, { song: 3 });
  assert.equal(saved.career.xp, 42);
});
