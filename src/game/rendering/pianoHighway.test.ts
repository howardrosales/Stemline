import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry } from './geometry';
import { KERB_IN, KERB_OUT } from './paint/edge';
import { RIM_LAYERS } from './paint/pianoRim';
import { pianoKeyPath } from './paint/pianoShape';

test('the case rim stays between the lanes and the edge of the road layer', () => {
  assert.deepEqual([RIM_LAYERS[0][0], RIM_LAYERS[0][1]], [KERB_IN, KERB_OUT]);
  for (const [f0, f1, , alpha] of RIM_LAYERS) {
    assert.ok(KERB_IN <= f0 && f0 < f1 && f1 <= KERB_OUT);
    assert.ok(alpha > 0 && alpha <= 1);
  }
});

test('a rounded key never rounds off more than its corners', () => {
  const radii: number[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_target, key) =>
      key === 'arcTo' ? (_a: number, _b: number, _c: number, _d: number, r: number) => radii.push(r) : () => {},
  }) as unknown as CanvasRenderingContext2D;
  pianoKeyPath(ctx, 100, 40, 10, 100, 42, 30);
  // A sliver far up the road.
  pianoKeyPath(ctx, 100, 4, 10, 100, 4, 11);
  assert.equal(radii.length, 8);
  assert.ok(radii.slice(0, 4).every((r) => r > 0 && r <= 6));
  assert.ok(radii.slice(4).every((r) => r >= 0 && r <= 0.5));
  // Upside down (nothing to draw) stays a plain outline.
  pianoKeyPath(ctx, 0, 4, 11, 0, 4, 10);
  assert.ok(radii.slice(8).every((r) => r === 0));
});
