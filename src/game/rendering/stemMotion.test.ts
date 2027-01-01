import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StemMotionSet } from '../../model/stemMotion';
import type { StemId } from '../types';
import { computeGeometry } from './geometry';
import type { AnyCanvas, AnyCanvasCtx } from './paint/canvas';
import { MotionFrame, StemMotionFx, lastAtOrBefore, punchStrength } from './paint/stemMotion';

/** A canvas that only counts what is painted on it. */
function recorder() {
  const calls: string[] = [];
  const painted = new Set(['drawImage', 'fill', 'stroke', 'fillRect']);
  const gradient = { addColorStop() {} };
  const ctx = new Proxy({ globalAlpha: 1, globalCompositeOperation: 'source-over' } as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key.startsWith('create')) return () => gradient;
      return () => {
        if (painted.has(key)) calls.push(key);
      };
    },
  }) as unknown as AnyCanvasCtx;
  return { ctx, calls };
}

const track = {
  level: new Uint8Array(200).fill(200),
  times: Float32Array.from([1]),
  power: Float32Array.from([1]),
};
const motion: StemMotionSet = { drums: track, bass: track, guitar: track, piano: track };
const STEMS: StemId[] = ['drums', 'bass', 'guitar', 'piano'];

function paint(frame: Partial<MotionFrame>, width = 390, height = 844) {
  const fx = new StemMotionFx(
    () => ({ width: 1, height: 1, getContext: () => recorder().ctx }) as unknown as AnyCanvas
  );
  fx.setMotion(motion);
  const { ctx, calls } = recorder();
  const g = computeGeometry(width, height, 1);
  const full = { stem: 'drums', songTime: 1.05, fullBand: false, presence: 1, lowDetail: false, ...frame } as MotionFrame;
  fx.drawBehind(ctx, g, full);
  fx.drawEdges(ctx, g, full);
  return { calls, ctx };
}

test('every part moves the stage, on phones and desktops, and leaves the canvas as it was', () => {
  for (const stem of STEMS) {
    for (const [w, h] of [[390, 844], [1280, 720]]) {
      const { calls, ctx } = paint({ stem }, w, h);
      assert.ok(calls.length > 0, `${stem} at ${w}x${h}`);
      assert.equal(ctx.globalAlpha, 1);
      assert.equal(ctx.globalCompositeOperation, 'source-over');
    }
  }
});

test('the stage is still while the part is muted by a miss', () => {
  for (const stem of STEMS) assert.equal(paint({ stem, presence: 0 }).calls.length, 0);
});

test('full band adds the other parts', () => {
  assert.ok(paint({ fullBand: true }).calls.length > paint({}).calls.length);
});

test('finds the newest hit at a song time', () => {
  assert.equal(lastAtOrBefore([1, 2, 3], 0.5), -1);
  assert.equal(lastAtOrBefore([1, 2, 3], 2), 1);
  assert.equal(lastAtOrBefore([1, 2, 3], 9), 2);
});

test('a drum roll cannot strobe', () => {
  assert.equal(punchStrength([1, 1.5], [1, 1], 1, 0.4), 1);
  assert.ok(punchStrength([1, 1.1], [1, 1], 1, 0.4) < 0.4);
  // Quiet hats in between do not damp the backbeat.
  assert.equal(punchStrength([1, 1.4, 1.5], [1, 0.2, 1], 2, 0.4), 1);
});
