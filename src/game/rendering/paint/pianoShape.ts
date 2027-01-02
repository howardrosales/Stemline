/**
 * The piano highway's one shape: a key block with softly rounded corners. The
 * pad, the note and the end of a sustain are all cut from it, so what falls
 * down a lane is the same object as what it lands on.
 */
import type { AnyCanvasCtx } from './canvas';

/** Corner radius as a share of the shape's depth, and of its half width. */
const CORNER_OF_DEPTH = 0.3;
const CORNER_OF_HALF_W = 0.14;

/** Starts a new path: a rounded key in perspective, level at the top and bottom. */
export function pianoKeyPath(
  ctx: AnyCanvasCtx,
  backCx: number,
  backHalfW: number,
  backY: number,
  frontCx: number,
  frontHalfW: number,
  frontY: number
): void {
  const r = Math.max(
    0,
    Math.min((frontY - backY) * CORNER_OF_DEPTH, Math.min(backHalfW, frontHalfW) * CORNER_OF_HALF_W)
  );
  // The far corners are a touch tighter, as they would be seen in perspective.
  const far = r * 0.75;
  ctx.beginPath();
  ctx.moveTo(backCx, backY);
  ctx.arcTo(backCx + backHalfW, backY, frontCx + frontHalfW, frontY, far);
  ctx.arcTo(frontCx + frontHalfW, frontY, frontCx - frontHalfW, frontY, r);
  ctx.arcTo(frontCx - frontHalfW, frontY, backCx - backHalfW, backY, r);
  ctx.arcTo(backCx - backHalfW, backY, backCx + backHalfW, backY, far);
  ctx.closePath();
}
