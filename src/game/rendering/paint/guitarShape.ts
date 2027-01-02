/**
 * The guitar highway's one shape: a round fret button lying on the neck, seen
 * at the same tilt as the pearl inlays. The note, the ferrule it lands in, the
 * ripple after a hit and the end of a sustain are all cut from it.
 *
 * It is made of what the neck is made of: a nickel collar (the fret wire), a
 * domed cap in the lane's colour and a pearl dot (the inlays). Flat fills and
 * strokes only.
 */
import type { LaneColorSet } from '../palette';
import type { AnyCanvasCtx } from './canvas';
import { drumWallPath } from './drumShape';

/** Height over width of a circle lying on the neck; the inlays use the same. */
export const GEM_TILT = 0.56;
/** A note's radius as a share of its lane. */
export const GEM_RADIUS = 0.305;
/** A note's side wall, as a share of its radius. */
export const GEM_WALL = 0.16;

export const NICKEL = '#B4AEA1';
export const NICKEL_LIGHT = '#F1ECE0';
export const NICKEL_DARK = '#57514A';
export const PEARL = '#F3F0E6';

const TAU = Math.PI * 2;

/** Starts a new path: a circle lying on the neck. */
export function gemPath(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  rx: number,
  ry: number = rx * GEM_TILT
): void {
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
}

/**
 * The domed cap and its pearl. `rx` is the radius of the collar around it.
 * A note wears it, and so does a ferrule with a finger on it.
 */
export function drawGemCap(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  rx: number,
  pal: LaneColorSet
): void {
  const ry = rx * GEM_TILT;
  gemPath(ctx, cx, cy, rx * 0.8, ry * 0.79);
  ctx.fillStyle = pal.base;
  ctx.fill();
  ctx.strokeStyle = pal.frontWall;
  ctx.lineWidth = Math.max(0.6, rx * 0.04);
  ctx.stroke();

  // Far-off buttons are a few pixels tall: the plain cap reads better there.
  if (ry < 4) return;
  gemPath(ctx, cx, cy - ry * 0.12, rx * 0.56, ry * 0.5);
  ctx.fillStyle = pal.topHighlight;
  ctx.fill();
  gemPath(ctx, cx, cy - ry * 0.12, rx * 0.2);
  ctx.fillStyle = PEARL;
  ctx.fill();
}

export interface GuitarNoteShape {
  cx: number;
  /** The timing position: the middle of what is seen. */
  cy: number;
  /** Width of the lane at the note, on screen: the button scales with the road. */
  laneW: number;
  /** Road scale at the note, for line weights. */
  scale: number;
}

export function drawGuitarNote(ctx: AnyCanvasCtx, s: GuitarNoteShape, pal: LaneColorSet): void {
  const rx = s.laneW * GEM_RADIUS;
  if (rx <= 0.5) return;
  const ry = rx * GEM_TILT;
  const wall = rx * GEM_WALL;
  const cy = s.cy - wall / 2;

  // Contact shadow on the wood.
  gemPath(ctx, s.cx, cy + wall + 2.5 * s.scale, rx * 1.09, ry * 1.09);
  ctx.fillStyle = 'rgba(4,3,2,0.6)';
  ctx.fill();

  drumWallPath(ctx, s.cx, cy, rx, ry, wall);
  ctx.fillStyle = NICKEL_DARK;
  ctx.fill();

  gemPath(ctx, s.cx, cy, rx, ry);
  ctx.fillStyle = NICKEL;
  ctx.fill();
  ctx.strokeStyle = NICKEL_LIGHT;
  ctx.lineWidth = Math.max(0.6, 1.4 * s.scale);
  ctx.stroke();

  drawGemCap(ctx, s.cx, cy, rx, pal);
}
