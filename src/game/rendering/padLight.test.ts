import assert from 'node:assert/strict';
import test from 'node:test';
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { computeGeometry } from './geometry';
import { AnyCanvas, AnyCanvasCtx } from './paint/canvas';
import { drawPadCore, drawPadHalo } from './paint/padLight';
import { padTop, receptorPath } from './paint/receptorFace';
import { MOODS, stageLayout, zoneTargets } from './stageModel';
import { StageShow } from './stageShow';

/** A context that accepts every call and remembers what was asked of it. */
function recorder() {
  const calls: Array<{ name: string; args: unknown[]; alpha: number }> = [];
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const gradient = { addColorStop() {} };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push({ name: key, args, alpha: target.globalAlpha as number });
        return key.startsWith('create') ? gradient : undefined;
      };
    },
    set(target, key: string, value) {
      target[key] = value;
      return true;
    },
  }) as unknown as AnyCanvasCtx;
  return { ctx, calls };
}

const pad = { backCx: 100, frontCx: 100, backHalfW: 40, frontHalfW: 44, backY: 200, frontY: 230 };

test('pad light is drawn from the pad outline, never as a bar across it', () => {
  for (const part of SPATIAL_STEM_ORDER) {
    const { ctx, calls } = recorder();
    drawPadCore(ctx, part, pad, 0, 1);
    drawPadHalo(ctx, part, pad, 0, 1, 1);
    const names = new Set(calls.map((c) => c.name));
    assert.ok(names.has('fill') && names.has('stroke'), part);
    assert.ok(!names.has('fillRect') && !names.has('rect') && !names.has('drawImage'), part);
    assert.equal(ctx.globalCompositeOperation, 'source-over');
    assert.equal(ctx.globalAlpha, 1);
  }
});

test('the top of each pad is where its own outline starts', () => {
  assert.equal(padTop('bass', pad), pad.backY);
  assert.equal(padTop('piano', pad), pad.backY);
  assert.ok(padTop('guitar', pad) < pad.backY, 'a ferrule reaches above its footprint');
  const { ctx, calls } = recorder();
  receptorPath(ctx, 'drums', pad);
  const [, cy, , ry] = calls.find((c) => c.name === 'ellipse')!.args as number[];
  assert.equal(padTop('drums', pad), cy - ry);
});

/** How strongly each zone's lit layer was copied on the next frame. */
function zoneLight(flare: StemId | 'room' | null): Record<StemId, number> {
  const g = computeGeometry(1280, 720, 1);
  const surfaces: object[] = [];
  const show = new StageShow((width, height) => {
    const { ctx } = recorder();
    const surface = { width, height, getContext: () => ctx };
    surfaces.push(surface);
    return surface as unknown as AnyCanvas;
  });
  show.ensure(g, MOODS[0], { drums: false, bass: false, guitar: false, piano: false });
  const lit = surfaces[1];
  show.update(1 / 60, 'drums', zoneTargets('drums', 0, false), true);
  if (flare) show.flare(flare === 'room' ? undefined : flare);

  const { ctx, calls } = recorder();
  show.draw(ctx, g, { stem: 'drums', fullBand: false, pulse: 0, clock: 0, presence: 1, motion: true });
  const layout = stageLayout(g);
  const out = {} as Record<StemId, number>;
  for (const stem of SPATIAL_STEM_ORDER) {
    const r = layout.zones[stem][0];
    const copy = calls.find(
      (c) => c.name === 'drawImage' && c.args[0] === lit && c.args[1] === Math.round(r.x) && c.args[2] === Math.round(r.y)
    );
    out[stem] = copy?.alpha ?? 0;
  }
  return out;
}

test("one stem's lock swells its own zone and leaves the others as they were", () => {
  const quiet = zoneLight(null);
  const locked = zoneLight('drums');
  for (const stem of ['bass', 'guitar', 'piano'] as const) assert.equal(locked[stem], quiet[stem], stem);
  const room = zoneLight('room');
  for (const stem of ['bass', 'guitar', 'piano'] as const) assert.ok(room[stem] > quiet[stem] + 0.3, stem);
});
