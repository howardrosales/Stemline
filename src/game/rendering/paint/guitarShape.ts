/**
 * The guitar highway's one shape: a pick, tip toward the player. The note, the
 * pad it lands on and the ripple after a hit are all cut from it.
 */
import type { AnyCanvasCtx } from './canvas';

/** Height of a pick as a share of its half width. */
export const PICK_ASPECT = 1.28;

/** Starts a new path: a pick whose bounding box is centred on (cx, cy). */
export function pickPath(
  ctx: AnyCanvasCtx,
  cx: number,
  cy: number,
  halfW: number,
  height: number = halfW * PICK_ASPECT
): void {
  const top = cy - height / 2;
  const tip = cy + height / 2;
  ctx.beginPath();
  ctx.moveTo(cx, top);
  ctx.bezierCurveTo(cx + halfW * 0.64, top, cx + halfW, top + height * 0.07, cx + halfW, top + height * 0.29);
  ctx.bezierCurveTo(cx + halfW, top + height * 0.53, cx + halfW * 0.3, tip, cx, tip);
  ctx.bezierCurveTo(cx - halfW * 0.3, tip, cx - halfW, top + height * 0.53, cx - halfW, top + height * 0.29);
  ctx.bezierCurveTo(cx - halfW, top + height * 0.07, cx - halfW * 0.64, top, cx, top);
  ctx.closePath();
}

export interface GuitarNoteShape {
  cx: number;
  /** The timing position: the middle of what is seen. */
  cy: number;
  /** Width of the lane at the note, on screen: the pick scales with the road. */
  laneW: number;
  /** Road scale at the note, for line weights. */
  scale: number;
}

export interface GuitarNoteColors {
  base: string;
  topHighlight: string;
  frontWall: string;
  tailCap: string;
}

/** A pick in the lane's colour: a thin slab, one soft sheen, nothing else. */
export function drawGuitarNote(ctx: AnyCanvasCtx, s: GuitarNoteShape, pal: GuitarNoteColors): void {
  const halfW = s.laneW * 0.305;
  if (halfW <= 0.5) return;
  const h = halfW * PICK_ASPECT;
  const thick = h * 0.13;
  const cy = s.cy - thick / 2;

  pickPath(ctx, s.cx, cy + thick + 2.5 * s.scale, halfW * 1.08, h * 1.05);
  ctx.fillStyle = 'rgba(4,3,2,0.6)';
  ctx.fill();

  pickPath(ctx, s.cx, cy + thick, halfW, h);
  ctx.fillStyle = pal.frontWall;
  ctx.fill();

  pickPath(ctx, s.cx, cy, halfW, h);
  ctx.fillStyle = pal.base;
  ctx.fill();
  ctx.strokeStyle = pal.tailCap;
  ctx.lineWidth = Math.max(0.8, 1.8 * s.scale);
  ctx.stroke();

  if (h < 8) return;
  pickPath(ctx, s.cx, cy - h * 0.13, halfW * 0.66, h * 0.44);
  ctx.fillStyle = pal.topHighlight;
  ctx.fill();
}
