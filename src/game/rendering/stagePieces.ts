/**
 * Which parts of the stage can actually be seen. The road deck is copied over
 * the stage every frame and is solid from a little below the horizon, so stage
 * pixels under it would be filled and then thrown away.
 *
 * Everything here is in whole device pixels, so the pieces are copied one to
 * one: no resampling and no seams.
 */
import type { HighwayGeometry } from './geometry';
import { AnyCanvas, AnyCanvasCtx, halfSpanAtY } from './paint/canvas';
import type { Rect } from './stageModel';

/** Share of the way from horizon to bottom where the deck turns solid (paintDeck). */
export const DECK_SOLID_FROM = 0.22;
/** Share of the road's half width that is skipped. The slab reaches 1.0. */
const HOLE_HALF = 0.99;
/** Device pixels kept under the road, clear of its antialiased edges. */
const MARGIN = 2;
/** Rows of pieces used to follow the road's slanted edges. */
const BANDS = 8;

/** The whole canvas, less the inside of the solid road. Pieces never overlap. */
export function stagePieces(g: HighwayGeometry, pw: number, ph: number): Rect[] {
  const solidY = g.topY + DECK_SOLID_FROM * (g.bottomY - g.topY);
  const top = Math.min(ph, Math.max(0, Math.ceil(solidY * g.dpr) + MARGIN));
  const pieces: Rect[] = [];
  const add = (x: number, y: number, w: number, h: number) => {
    if (w > 0 && h > 0) pieces.push({ x, y, w, h });
  };
  add(0, 0, pw, top);
  for (let i = 0; i < BANDS; i++) {
    const y0 = top + Math.floor(((ph - top) * i) / BANDS);
    const y1 = top + Math.floor(((ph - top) * (i + 1)) / BANDS);
    // The road is narrowest at the top of each band.
    const half = halfSpanAtY(g, y0 / g.dpr) * HOLE_HALF;
    const left = Math.min(pw, Math.max(0, Math.floor((g.centerX - half) * g.dpr) + MARGIN));
    const right = Math.max(left, Math.min(pw, Math.ceil((g.centerX + half) * g.dpr) - MARGIN));
    add(0, y0, left, y1 - y0);
    add(right, y0, pw - right, y1 - y0);
  }
  return pieces;
}

/** The visible parts of `rects` (CSS pixels), as device-pixel rectangles. */
export function clipToPieces(rects: readonly Rect[], pieces: readonly Rect[], dpr: number): Rect[] {
  const out: Rect[] = [];
  for (const r of rects) {
    // Rounded edges, so neighbouring zones never overlap or leave a seam.
    const x0 = Math.round(r.x * dpr);
    const y0 = Math.round(r.y * dpr);
    const x1 = Math.round((r.x + r.w) * dpr);
    const y1 = Math.round((r.y + r.h) * dpr);
    for (const p of pieces) {
      const x = Math.max(x0, p.x);
      const y = Math.max(y0, p.y);
      const w = Math.min(x1, p.x + p.w) - x;
      const h = Math.min(y1, p.y + p.h) - y;
      if (w > 0 && h > 0) out.push({ x, y, w, h });
    }
  }
  return out;
}

/**
 * Draws a soft sprite over (x, y, w, h), in CSS pixels, leaving out whatever the
 * solid road is about to cover. Cuts fall on whole device pixels, so the visible
 * part comes out as one draw of the whole sprite would.
 */
export function drawBesideRoad(
  ctx: AnyCanvasCtx,
  sprite: AnyCanvas,
  pieces: readonly Rect[],
  dpr: number,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const left = x * dpr;
  const top = y * dpr;
  const right = (x + w) * dpr;
  const bottom = (y + h) * dpr;
  // Sprite pixels per device pixel.
  const kx = sprite.width / (w * dpr);
  const ky = sprite.height / (h * dpr);
  for (const p of pieces) {
    const x0 = Math.max(left, p.x);
    const y0 = Math.max(top, p.y);
    const x1 = Math.min(right, p.x + p.w);
    const y1 = Math.min(bottom, p.y + p.h);
    if (x1 <= x0 || y1 <= y0) continue;
    ctx.drawImage(
      sprite,
      (x0 - left) * kx,
      (y0 - top) * ky,
      (x1 - x0) * kx,
      (y1 - y0) * ky,
      x0 / dpr,
      y0 / dpr,
      (x1 - x0) / dpr,
      (y1 - y0) / dpr
    );
  }
}
