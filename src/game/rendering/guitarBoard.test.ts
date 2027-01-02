import test from 'node:test';
import assert from 'node:assert/strict';
import { projectTimeToDepth } from '../engine';
import { computeGeometry, computeLaneLayout } from './geometry';
import { remAtDepth } from './paint/guitarBoard';
import { GEM_RADIUS, GEM_TILT, GEM_WALL, drawGuitarNote } from './paint/guitarShape';
import { LANE_PALETTE } from './palette';
import { emptyReceptorShape, guitarFerrule, setReceptorShape } from './paint/receptorFace';

const SIZES = [
  [1280, 800],
  [390, 844],
  [844, 390],
] as const;

test('the guitar board scrolls at exactly note speed at every depth', () => {
  for (const [w, h] of SIZES) {
    const g = computeGeometry(w, h, 1);
    for (const lookahead of [1.4, 3.2]) {
      for (let depth = 0.02; depth <= g.bottomDepth; depth += 0.05) {
        const time = 10 + remAtDepth(depth, g.perspectiveRatio) * lookahead;
        const back = projectTimeToDepth(time, 10, lookahead, g.perspectiveRatio);
        assert.ok(Math.abs(back - depth) < 1e-9, `${w}x${h} at ${depth}: ${back}`);
      }
    }
  }
});

test('a guitar ferrule is wider than its note and stays inside its lane', () => {
  for (const [w, h] of SIZES) {
    const g = computeGeometry(w, h, 2);
    const layout = computeLaneLayout(g);
    for (let lane = 0; lane < 4; lane++) {
      const shape = setReceptorShape(emptyReceptorShape(), g, layout, lane, false, 0);
      const { rx } = guitarFerrule(shape);
      assert.ok(rx > layout.judgeLaneW * GEM_RADIUS, 'ferrule narrower than the note');
      assert.ok(rx < layout.judgeLaneW * 0.5, 'ferrule spills into the next lane');
    }
  }
});

test('a guitar note is centred on its timing position', () => {
  const spans: number[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key) => {
      if (key === 'ellipse') return (_x: number, y: number, _rx: number, ry: number) => spans.push(y - ry, y + ry);
      return key in target ? target[key as string] : () => {};
    },
  }) as unknown as CanvasRenderingContext2D;
  const laneW = 170;
  drawGuitarNote(ctx, { cx: 0, cy: 500, laneW, scale: 1 }, LANE_PALETTE[0]);
  const rx = laneW * GEM_RADIUS;
  // The first ellipse is the contact shadow, which hangs below by design.
  const body = spans.slice(2);
  assert.ok(Math.abs((Math.min(...body) + Math.max(...body)) / 2 - 500) < 0.5);
  assert.ok(Math.abs(Math.max(...body) - Math.min(...body) - rx * (2 * GEM_TILT + GEM_WALL)) < 0.5);
});
