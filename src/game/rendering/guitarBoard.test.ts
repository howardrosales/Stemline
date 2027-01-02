import test from 'node:test';
import assert from 'node:assert/strict';
import { projectTimeToDepth } from '../engine';
import { computeGeometry, computeLaneLayout } from './geometry';
import { remAtDepth } from './paint/guitarBoard';
import { emptyReceptorShape, guitarPadPick, setReceptorShape } from './paint/receptorFace';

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

test('a guitar socket is wider than its pick and stays inside its lane', () => {
  for (const [w, h] of SIZES) {
    const g = computeGeometry(w, h, 2);
    const layout = computeLaneLayout(g);
    for (let lane = 0; lane < 4; lane++) {
      const shape = setReceptorShape(emptyReceptorShape(), g, layout, lane, false, 0);
      const { halfW } = guitarPadPick(shape);
      assert.ok(halfW >= layout.judgeLaneW * 0.305, 'socket narrower than the pick');
      assert.ok(halfW < layout.judgeLaneW * 0.5, 'socket spills into the next lane');
    }
  }
});
