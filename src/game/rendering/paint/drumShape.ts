/**
 * The one shape the drum highway is built from: a shallow drum seen from the
 * player's seat. Notes, pads, ripples and sustain caps all use it, so they
 * read as one kit. Flat fills and strokes only.
 */
import type { LaneColorSet } from '../palette';
import type { AnyCanvasCtx } from './canvas';

/** How flat a circle lying on the road looks: height over width. */
export const DRUM_TILT = 0.35;
/** A drum's side wall, as a share of its radius. */
export const DRUM_WALL = 0.16;
/** A pad's head is this much taller than half its perspective footprint. */
export const PAD_RY_PER_DEPTH = 0.56;

export const DRUM_CHROME = '#AEB8C6';
export const DRUM_CHROME_LIGHT = '#EEF2F7';
/** The dark red lacquer of the shell, shared with the road's edges. */
export const DRUM_SHELL = '#3A1A15';

/** A whole ellipse as its own path. */
export function drumHeadPath(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): void {
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
}

/** The visible side of a drum: from the rim at `cy` down by `wall`. */
export function drumWallPath(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  wall: number
): void {
  ctx.beginPath();
  ctx.ellipse(cx, cy + wall, rx, ry, 0, 0, Math.PI);
  ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0, true);
  ctx.closePath();
}

/**
 * A note: a small drum in the lane's colour. `cy` is the middle of its head,
 * so the whole disc spans `cy - ry` to `cy + ry + wall`.
 */
export function drawDrumNote(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  rx: number,
  pal: LaneColorSet
): void {
  const ry = rx * DRUM_TILT;
  const wall = rx * DRUM_WALL;
  const outline = Math.max(0.8, rx * 0.032);

  // Contact shadow on the deck.
  drumHeadPath(ctx, cx, cy + wall * 1.35, rx * 1.08, ry * 1.08);
  ctx.fillStyle = 'rgba(5, 6, 9, 0.6)';
  ctx.fill();

  drumWallPath(ctx, cx, cy, rx, ry, wall);
  ctx.fillStyle = pal.frontWall;
  ctx.fill();
  ctx.strokeStyle = '#07090C';
  ctx.lineWidth = outline;
  ctx.stroke();

  drumHeadPath(ctx, cx, cy, rx, ry);
  ctx.fillStyle = pal.base;
  ctx.fill();
  ctx.stroke();

  // Far-off notes are a few pixels tall: the plain disc reads better there.
  if (ry < 3) return;
  // The hoop around the head, then the soft spot where the stick lands.
  drumHeadPath(ctx, cx, cy, rx * 0.8, ry * 0.76);
  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = Math.max(1, rx * 0.07);
  ctx.stroke();
  drumHeadPath(ctx, cx, cy, rx * 0.36, ry * 0.34);
  ctx.fillStyle = 'rgba(255,255,255,0.24)';
  ctx.fill();
}
