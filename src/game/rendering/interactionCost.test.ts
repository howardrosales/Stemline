/** What a tap or a held sustain adds to a frame stays as small as what it shows. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { computeGeometry, computeLaneLayout } from './geometry';
import { AnyCanvas, AnyCanvasCtx } from './paint/canvas';
import { LaneGlowOverlays } from './paint/laneGlow';
import { drawBesideRoad, stagePieces } from './stagePieces';

const g = computeGeometry(390, 844, 2);

test('a lit lane is filled in its own outline, not blitted as a box', () => {
  const calls: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
      return () => calls.push(key);
    },
  }) as unknown as AnyCanvasCtx;
  const glow = new LaneGlowOverlays();
  glow.ensure(ctx, g, computeLaneLayout(g));

  glow.draw(ctx, 0, new Float32Array(5));
  assert.equal(calls.length, 0, 'an unlit road costs nothing');

  glow.draw(ctx, 0b0101, new Float32Array(5));
  assert.equal(calls.filter((c) => c === 'fill').length, 2);
  assert.equal(calls.includes('drawImage'), false);
});

test('a glow under the road is drawn only where it shows, without shifting it', () => {
  const pieces = stagePieces(g, 780, 1688);
  const sprite = { width: 128, height: 128 } as AnyCanvas;
  const draws: number[][] = [];
  const ctx = {
    drawImage: (_: unknown, ...a: number[]) => draws.push(a),
  } as unknown as AnyCanvasCtx;
  const [x, y, w, h] = [-40, 300, 470, 400];
  drawBesideRoad(ctx, sprite, pieces, g.dpr, x, y, w, h);

  let area = 0;
  for (const [sx, sy, sw, sh, dx, dy, dw, dh] of draws) {
    // Each part samples the sprite where the whole draw would have.
    assert.ok(Math.abs(sx - ((dx - x) / w) * 128) < 1e-6);
    assert.ok(Math.abs(sy - ((dy - y) / h) * 128) < 1e-6);
    assert.ok(Math.abs(sw - (dw / w) * 128) < 1e-6);
    assert.ok(Math.abs(sh - (dh / h) * 128) < 1e-6);
    area += dw * dh;
  }
  const onScreen = 390 * h;
  assert.ok(area > 0 && area < onScreen * 0.8, 'the covered middle is left out');
});
