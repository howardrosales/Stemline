import test from 'node:test';
import assert from 'node:assert/strict';
import { ABSORB_SEC, AbsorbPool, absorbShape, isFreshStrike } from './paint/absorb';
import { HighwayPainter } from './painter';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED, NOTE_PENDING, RenderFrameSnapshot } from './protocol';
import { buildSongRenderIndex } from './sceneBuilder';
import { HighwaySong } from '../types';

test('only a note leaving the road by being struck is taken in', () => {
  assert.ok(isFreshStrike(NOTE_PENDING, NOTE_HIT));
  assert.ok(isFreshStrike(NOTE_PENDING, NOTE_HOLDING));
  assert.ok(!isFreshStrike(NOTE_HOLDING, NOTE_HIT), 'a finished sustain has no gem left');
  assert.ok(!isFreshStrike(NOTE_PENDING, NOTE_MISSED));
  assert.ok(!isFreshStrike(NOTE_HIT, NOTE_PENDING));
});

test('the gem starts as it arrived and ends gone', () => {
  assert.deepEqual(absorbShape(0, true), { travel: 0, scaleX: 1, scaleY: 1, alpha: 1 });
  const end = absorbShape(1, true);
  assert.equal(end.travel, 1);
  assert.equal(end.alpha, 0);
  assert.ok(end.scaleY > 0 && end.scaleY < end.scaleX);
  // With motion off it only fades.
  const still = absorbShape(0.5, false);
  assert.deepEqual([still.travel, still.scaleX, still.scaleY], [0, 1, 1]);
  assert.ok(still.alpha > 0 && still.alpha < 1);
});

test('the pool finishes on its own and never grows', () => {
  const pool = new AbsorbPool();
  for (let i = 0; i < 40; i++) pool.add(i);
  assert.equal(pool.slots.length, 16);
  pool.advance(ABSORB_SEC / 2);
  assert.ok(pool.busy);
  pool.advance(ABSORB_SEC);
  assert.ok(!pool.busy);
});

test('the painter takes in hits, and forgets them when the part changes', () => {
  const gradient = { addColorStop: () => {} };
  const surface = (width: number, height: number) => {
    const ctx: Record<string | symbol, unknown> = new Proxy({} as Record<string | symbol, unknown>, {
      get: (t, key) =>
        key in t
          ? t[key]
          : key === 'canvas'
            ? canvas
            : String(key).startsWith('create')
              ? () => gradient
              : () => {},
    });
    const canvas = { width, height, getContext: () => ctx };
    return canvas as unknown as OffscreenCanvas;
  };
  const painter = new HighwayPainter(surface(1, 1).getContext('2d')!, 390, 844, 2, surface);
  const note = { id: 'n', stem: 'piano' as const, spotTime: 1, lane: 1, type: 'tap' as const, length: 0 };
  const song: HighwaySong = {
    id: 's', title: 's', bpm: 120, duration: 5, sections: [], beats: [0, 0.5, 1], downbeats: [0],
    stems: { drums: [], bass: [], guitar: [], piano: [note] },
  };
  painter.setSongIndex(buildSongRenderIndex(song));
  const pool = (painter as unknown as { absorbing: AbsorbPool }).absorbing;
  const snap = (over: Partial<RenderFrameSnapshot>): RenderFrameSnapshot => ({
    phase: 'playing', activeStem: 'piano', scrollSpeed: 1, songTime: 1, ducked: false,
    pressedMask: 0, clockRate: 1, ...over,
  });

  painter.applySnapshot(snap({ fullStatus: new Uint8Array([NOTE_PENDING]) }));
  assert.ok(!pool.busy);
  painter.applySnapshot(snap({ statusDeltas: [0, NOTE_HIT] }));
  assert.ok(pool.busy);
  painter.render(0.016);
  assert.ok(pool.busy);
  painter.applySnapshot(snap({ activeStem: 'drums' }));
  assert.ok(!pool.busy);
});
