import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry } from './geometry';
import type { AnyCanvas, AnyCanvasCtx } from './paint/canvas';
import { halfSpanAtY } from './paint/canvas';
import { DECK_SOLID_FROM, clipToPieces, stagePieces } from './stagePieces';
import { StageShow } from './stageShow';
import { MOODS, Rect, zoneTargets } from './stageModel';

const SIZES = [
  [390, 844, 2],
  [360, 640, 2],
  [844, 390, 2],
  [1280, 720, 1],
  [1366, 768, 1.25],
] as const;

const inside = (r: Rect, x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

test('the stage pieces skip only pixels under the solid road, and never overlap', () => {
  for (const [w, h, dpr] of SIZES) {
    const g = computeGeometry(w, h, dpr);
    const pw = Math.floor(w * dpr);
    const ph = Math.floor(h * dpr);
    const pieces = stagePieces(g, pw, ph);
    const solidY = g.topY + DECK_SOLID_FROM * (g.bottomY - g.topY);
    let skipped = 0;
    for (let y = 0; y < ph; y += 3) {
      for (let x = 0; x < pw; x += 3) {
        const copies = pieces.filter((p) => inside(p, x, y)).length;
        assert.ok(copies <= 1, `${w}x${h}: overlap at ${x},${y}`);
        if (copies) continue;
        skipped++;
        const cssY = y / dpr;
        assert.ok(cssY >= solidY, `${w}x${h}: skipped above the solid road at ${x},${y}`);
        assert.ok(Math.abs((x + 0.5) / dpr - g.centerX) < halfSpanAtY(g, cssY), `${w}x${h}: skipped beside the road`);
      }
    }
    assert.ok(skipped > 0, `${w}x${h}: nothing saved`);
  }
});

test('zone rectangles are cut to the pieces without losing visible pixels', () => {
  const pieces = [
    { x: 0, y: 0, w: 100, h: 50 },
    { x: 0, y: 50, w: 20, h: 50 },
    { x: 80, y: 50, w: 20, h: 50 },
  ];
  const cut = clipToPieces([{ x: 5, y: 20, w: 40, h: 20 }], pieces, 2);
  assert.deepEqual(cut, [
    { x: 10, y: 40, w: 80, h: 10 },
    { x: 10, y: 50, w: 10, h: 30 },
    { x: 80, y: 50, w: 10, h: 30 },
  ]);
});

/** A stage on fake surfaces that records which layer every copy came from. */
function rig() {
  const surfaces: { width: number; height: number; copies: unknown[] }[] = [];
  const recorder = (copies: unknown[]) =>
    new Proxy({} as Record<string | symbol, unknown>, {
      get: (target, key) => {
        if (key in target) return target[key];
        if (key === 'drawImage') return (source: unknown) => copies.push(source);
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => ({ addColorStop: () => {} });
        return () => {};
      },
    }) as unknown as AnyCanvasCtx;
  const show = new StageShow((width, height) => {
    const copies: unknown[] = [];
    const ctx = recorder(copies);
    const surface = { width, height, copies, getContext: () => ctx };
    surfaces.push(surface);
    return surface as unknown as AnyCanvas;
  });
  const g = computeGeometry(390, 844, 2);
  show.ensure(g, MOODS[0], { drums: false, bass: false, guitar: false, piano: false });
  const [dark, lit] = surfaces;
  /** One frame; returns how often each layer reached the screen. */
  const frame = (stem: 'drums' | 'bass', fullBand = false) => {
    show.update(1 / 60, stem, zoneTargets(stem, 0, fullBand), true);
    const copies: unknown[] = [];
    show.draw(recorder(copies), g, { stem, fullBand, pulse: 0.5, clock: 0, presence: 1, motion: true });
    const base = surfaces.find((s, i) => i > 1 && s.width === dark.width && s.height === dark.height);
    const count = (s: unknown) => copies.filter((c) => c === s).length;
    return { dark: count(dark), lit: count(lit), base: base ? count(base) : 0, baseSurface: base };
  };
  return { show, frame };
}

test('steady idle zones are baked once and repainted only when they change', () => {
  const { show, frame } = rig();
  const first = frame('drums');
  assert.equal(first.dark, 0, 'the screen starts from the baked layer');
  assert.ok(first.base > 0);
  const painted = first.baseSurface!.copies.length;
  frame('drums');
  frame('drums');
  assert.equal(first.baseSurface!.copies.length, painted, 'a steady stage is not repainted');

  // A flare takes its zone out of the baked layer until it has died away.
  const before = frame('drums').lit;
  show.flare('bass');
  assert.ok(frame('drums').lit > before);
  assert.ok(first.baseSurface!.copies.length > painted);
  for (let i = 0; i < 90; i++) frame('drums');
  assert.equal(frame('drums').lit, before);

  // A context loss paints everything again.
  const settled = first.baseSurface!.copies.length;
  show.invalidate();
  show.ensure(computeGeometry(390, 844, 2), MOODS[0], { drums: false, bass: false, guitar: false, piano: false });
  frame('drums');
  assert.ok(first.baseSurface!.copies.length > settled);
});

test('with every zone lit there is nothing to bake', () => {
  const { frame } = rig();
  const f = frame('drums', true);
  assert.equal(f.base, 0);
  assert.ok(f.dark > 0);
});
