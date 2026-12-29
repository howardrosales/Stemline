import assert from 'node:assert/strict';
import test from 'node:test';
import { PALETTES, WEATHER, deal, sceneChapters, stemScene } from './sceneMood';
import { SPATIAL_STEM_ORDER, SongSection } from '../types';

const song = { id: 'song-1', title: 'One' };

test('runs in a row never share a palette or weather, and all come round', () => {
  for (const stem of SPATIAL_STEM_ORDER) {
    const scenes = Array.from({ length: 60 }, (_, take) => stemScene(song, stem, take));
    for (let i = 1; i < scenes.length; i++) {
      assert.notEqual(scenes[i].palette, scenes[i - 1].palette);
      assert.notEqual(scenes[i].weather, scenes[i - 1].weather);
      assert.notEqual(scenes[i].key, scenes[i - 1].key);
    }
    assert.equal(new Set(scenes.slice(0, 10).map((s) => s.palette)).size, PALETTES[stem].length);
    assert.equal(new Set(scenes.slice(0, 10).map((s) => s.weather)).size, WEATHER[stem].length);
  }
});

test('the deal is repeatable and safe for tiny decks', () => {
  assert.equal(deal(5, 7, 123), deal(5, 7, 123));
  assert.equal(deal(1, 9, 1), 0);
  for (let t = 1; t < 20; t++) assert.notEqual(deal(2, t, 5), deal(2, t - 1, 5));
  // Seeds mixed with XOR can arrive negative.
  for (const seed of [-1, -7, -123456789]) {
    for (const n of [2, 3, 5]) {
      for (let t = 0; t < 12; t++) assert.ok(deal(n, t, seed) >= 0 && deal(n, t, seed) < n);
    }
  }
});

test('songs on the same run do not all look alike', () => {
  const looks = new Set(
    Array.from({ length: 30 }, (_, i) => {
      const s = stemScene({ id: `s${i}`, title: `${i}` }, 'guitar', 1);
      return `${s.palette}.${s.weather}.${s.feature}`;
    })
  );
  assert.ok(looks.size > 12, String(looks.size));
});

const sections: SongSection[] = [
  { start: 0, end: 10, label: 'intro' },
  { start: 10, end: 30, label: 'verse' },
  { start: 30, end: 50, label: 'chorus' },
  { start: 50, end: 70, label: 'verse' },
  { start: 70, end: 90, label: 'chorus' },
];

test('lighting follows the sections and a returning part keeps its look', () => {
  const chapters = sceneChapters({ ...song, sections }, [], 0.5, 3);
  assert.deepEqual(chapters.map((c) => c.start), [0, 10, 30, 50, 70]);
  assert.equal(chapters[2].show, chapters[4].show);
  assert.equal(chapters[2].light, chapters[4].light);
  assert.ok(chapters[2].power > chapters[1].power);
});

test('songs without sections still change with the arrangement', () => {
  const intensity = [...Array(40).fill(0.1), ...Array(40).fill(0.9), ...Array(40).fill(0.4)];
  const chapters = sceneChapters({ ...song, sections: [] }, intensity, 0.5, 0);
  assert.ok(chapters.length >= 3);
});
