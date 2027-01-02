import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry } from './geometry';
import { KERB_IN, KERB_OUT } from './paint/edge';
import {
  BLACK_IN,
  KEY_IN,
  KEY_OUT,
  depthOfReach,
  keyDetailDepth,
  reachOfDepth,
} from './paint/pianoKeys';
import { pianoKeyPath } from './paint/pianoShape';

const screens = [computeGeometry(1280, 720, 1), computeGeometry(390, 844, 2), computeGeometry(844, 390, 2)];

test('the keyboard sits between the lanes and the edge of the road layer', () => {
  assert.ok(KERB_IN < KEY_IN && KEY_IN < BLACK_IN && BLACK_IN < KEY_OUT && KEY_OUT < KERB_OUT);
});

test('key positions follow the same projection as the notes', () => {
  for (const g of screens) {
    assert.ok(Math.abs(depthOfReach(g, 0) - 1) < 1e-9);
    for (const depth of [0.1, 0.5, 1, g.bottomDepth]) {
      assert.ok(Math.abs(depthOfReach(g, reachOfDepth(g, depth)) - depth) < 1e-9);
    }
    const detail = keyDetailDepth(g);
    assert.ok(detail > 0 && detail < 0.6, `keys should resolve up the road, got ${detail}`);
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
