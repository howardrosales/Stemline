import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseSpeed, defaultScrollSpeed, scrollSpeedFor } from '../game/meta/scrollSpeed';
import { loadScrollPrefs, saveScrollPrefs } from './preferences';

const data = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    },
  },
});

const slow = { id: 'slow', bpm: 90 };
const fast = { id: 'fast', bpm: 165 };

test('default follows tempo gently and folds half or double time', () => {
  assert.equal(defaultScrollSpeed(70), 0.7);
  assert.equal(defaultScrollSpeed(110), 0.8);
  assert.equal(defaultScrollSpeed(130), 0.9);
  assert.equal(defaultScrollSpeed(165), 1);
  assert.equal(defaultScrollSpeed(220), 0.8);
  assert.equal(defaultScrollSpeed(55), 0.8);
  assert.equal(defaultScrollSpeed(0), 0.8);
  assert.equal(defaultScrollSpeed(Number.NaN), 0.8);
});

test('a chosen speed is saved for that song only', () => {
  data.clear();
  saveScrollPrefs(chooseSpeed(loadScrollPrefs(), slow, 1.4));
  assert.equal(scrollSpeedFor(loadScrollPrefs(), slow), 1.4);
  assert.equal(scrollSpeedFor(loadScrollPrefs(), fast), 1);
});

test('one speed for every song wins, and per-song choices come back afterwards', () => {
  const mine = chooseSpeed({ all: null, bySong: {} }, slow, 1.4);
  const everywhere = chooseSpeed({ ...mine, all: 1.4 }, fast, 1.7);
  assert.equal(scrollSpeedFor(everywhere, slow), 1.7);
  assert.equal(scrollSpeedFor({ ...everywhere, all: null }, slow), 1.4);
});

test('a speed set before this change is kept; the old default is not treated as a choice', () => {
  data.clear();
  data.set('stemline-prefs-v1', JSON.stringify({ scrollSpeed: 1.3, laneCount: 4 }));
  assert.equal(scrollSpeedFor(loadScrollPrefs(), fast), 1.3);
  data.set('stemline-prefs-v1', JSON.stringify({ scrollSpeed: 0.8, laneCount: 4 }));
  assert.equal(scrollSpeedFor(loadScrollPrefs(), fast), 1);
});
