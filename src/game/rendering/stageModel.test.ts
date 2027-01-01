import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_SONGS } from '../demoSongs';
import { SPATIAL_STEM_ORDER } from '../types';
import { computeGeometry } from './geometry';
import { RoadProgress } from './roadProgress';
import { MOODS, ZONE_ACTIVE, ZONE_IDLE, ZONE_LOCKED, songMood, stageLayout, zoneTargets } from './stageModel';

/** Phones both ways up, a tablet, laptops, a 4K screen and the small menu preview. */
const SIZES = [
  [320, 568], [390, 844], [430, 932], [568, 320], [844, 390], [932, 430],
  [768, 1024], [1280, 720], [1440, 900], [2560, 1440], [390, 420], [900, 800],
] as const;

test('the four zones tile every screen with no gap and no overlap', () => {
  for (const [w, h] of SIZES) {
    const { zones, stageY, rigBottom } = stageLayout(computeGeometry(w, h, 2));
    const rects = SPATIAL_STEM_ORDER.flatMap((stem) => zones[stem]);
    for (const r of rects) assert.ok(r.w >= 0 && r.h >= 0, `${w}x${h}: negative zone`);
    const area = rects.reduce((sum, r) => sum + r.w * r.h, 0);
    assert.ok(Math.abs(area - w * h) < 1, `${w}x${h}: covers ${area} of ${w * h}`);
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i];
        const b = rects[j];
        const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        assert.ok(across <= 0 || down <= 0, `${w}x${h}: zones overlap`);
      }
    }
    assert.ok(rigBottom < stageY && stageY < h, `${w}x${h}: bands out of order`);
  }
});

test('every spotlight aims at a spot on screen', () => {
  for (const [w, h] of SIZES) {
    const { aim } = stageLayout(computeGeometry(w, h, 1));
    for (const stem of SPATIAL_STEM_ORDER) {
      const [x0, y0, x1, y1] = aim[stem];
      for (const x of [x0, x1]) assert.ok(x >= 0 && x <= w, `${w}x${h} ${stem}: x ${x}`);
      for (const y of [y0, y1]) assert.ok(y >= 0 && y <= h, `${w}x${h} ${stem}: y ${y}`);
    }
  }
});

test('the light says what the band is doing', () => {
  // Drums played, nothing locked.
  assert.deepEqual(zoneTargets('drums', 0, false), [ZONE_ACTIVE, ZONE_IDLE, ZONE_IDLE, ZONE_IDLE]);
  // Moved to guitar with drums locked: drums stay lit behind.
  assert.deepEqual(zoneTargets('guitar', 0b0001, false), [ZONE_LOCKED, ZONE_IDLE, ZONE_ACTIVE, ZONE_IDLE]);
  // Full band: the whole stage.
  assert.deepEqual(zoneTargets('piano', 0b0111, true), [1, 1, 1, 1]);
});

test('full band reaches the stage only with at least three parts locked', () => {
  const read = (available: ('drums' | 'bass' | 'guitar')[]) =>
    new RoadProgress().read(
      { streak: 0, available, isLocked: (stem) => (available as string[]).includes(stem) },
      1
    );
  assert.equal(read(['drums', 'bass', 'guitar']).fullBand, true);
  assert.equal(read(['drums', 'bass']).fullBand, false);
});

test('the mood follows the song and never changes between plays', () => {
  const song = DEMO_SONGS[0].song;
  assert.equal(songMood(song), songMood(song));
  const empty = { drums: [], bass: [], guitar: [], piano: [] };
  assert.equal(songMood({ bpm: 72, duration: 200, stems: empty }), MOODS[0]);
  const busy = { ...empty, drums: Array(900).fill(song.stems.drums[0]) };
  assert.equal(songMood({ bpm: 175, duration: 200, stems: busy }), MOODS[3]);
});
