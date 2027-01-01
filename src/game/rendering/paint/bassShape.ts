/**
 * The bass highway's one shape: a soft rounded pad. The receptor, the note and
 * the end of a sustain are all cut from it, so what falls down a lane is the
 * same object as what it lands on.
 */
import { AnyCanvasCtx } from './canvas';

/** Corner radius as a share of the shape's depth. */
const CORNER = 0.42;
/** Notes shorter than this on screen are too small for a rim. */
const DETAIL_MIN_H = 7;

/** Starts a new path: a rounded pad in perspective, level at the top and bottom. */
export function bassPadPath(
  ctx: AnyCanvasCtx,
  backCx: number,
  backHalfW: number,
  backY: number,
  frontCx: number,
  frontHalfW: number,
  frontY: number
): void {
  const r = Math.max(0, (frontY - backY) * CORNER);
  ctx.beginPath();
  ctx.moveTo(backCx, backY);
  ctx.arcTo(backCx + backHalfW, backY, frontCx + frontHalfW, frontY, r);
  ctx.arcTo(frontCx + frontHalfW, frontY, frontCx - frontHalfW, frontY, r);
  ctx.arcTo(frontCx - frontHalfW, frontY, backCx - backHalfW, backY, r);
  ctx.arcTo(backCx - backHalfW, backY, backCx + backHalfW, backY, r);
  ctx.closePath();
}

export interface BassNoteShape {
  /** The top face. */
  backCx: number;
  backHalfW: number;
  topY: number;
  frontCx: number;
  frontHalfW: number;
  botY: number;
  /** The foot of the side wall, on the road. */
  baseCx: number;
  baseHalfW: number;
  baseY: number;
  /** Road scale at the note's near edge, for line weights. */
  scale: number;
}

export interface BassNoteColors {
  base: string;
  frontWall: string;
  /** The pale tint of the lane, as on the held pad's rim. */
  tailCap: string;
}

/**
 * A bass note: the pad, raised off the road, wearing the lane's colour, with
 * the pad's thick bar across it. Same footprint as every other instrument's
 * note, so timing reads the same on all of them.
 */
export function drawBassNote(ctx: AnyCanvasCtx, s: BassNoteShape, pal: BassNoteColors): void {
  const h = s.botY - s.topY;
  const drop = s.baseY - s.botY;
  const outlineW = Math.max(0.9, 1.8 * s.scale);

  // Contact shadow on the road.
  bassPadPath(
    ctx,
    s.backCx,
    s.backHalfW * 1.08,
    s.topY + drop,
    s.baseCx,
    s.baseHalfW * 1.09,
    s.baseY + 2.5 * s.scale
  );
  ctx.fillStyle = 'rgba(5, 6, 9, 0.72)';
  ctx.fill();

  // Side wall: the same outline, set down on the road under the face.
  bassPadPath(ctx, s.backCx, s.backHalfW, s.topY + drop, s.baseCx, s.baseHalfW, s.baseY);
  ctx.fillStyle = pal.frontWall;
  ctx.fill();
  ctx.strokeStyle = '#07090C';
  ctx.lineWidth = outlineW;
  ctx.stroke();

  // Face.
  bassPadPath(ctx, s.backCx, s.backHalfW, s.topY, s.frontCx, s.frontHalfW, s.botY);
  ctx.fillStyle = pal.base;
  ctx.fill();
  ctx.strokeStyle = '#07090C';
  ctx.lineWidth = outlineW;
  ctx.stroke();

  if (h <= 1.2) return;
  const cx = (s.backCx + s.frontCx) / 2;
  const cy = s.topY + h / 2;
  const half = (s.backHalfW + s.frontHalfW) / 2;

  // The pad's rim, just inside the edge.
  if (h >= DETAIL_MIN_H) {
    const inset = Math.max(1.5, h * 0.11);
    bassPadPath(
      ctx,
      s.backCx,
      s.backHalfW - inset,
      s.topY + inset,
      s.frontCx,
      s.frontHalfW - inset,
      s.botY - inset
    );
    ctx.strokeStyle = pal.tailCap;
    ctx.lineWidth = Math.max(1, h * 0.07);
    ctx.stroke();
  }

  // The pad's bar: one thick string.
  const prevCap = ctx.lineCap;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - half * 0.48, cy);
  ctx.lineTo(cx + half * 0.48, cy);
  ctx.strokeStyle = 'rgba(255,255,255,0.78)';
  ctx.lineWidth = h * 0.26;
  ctx.stroke();
  ctx.lineCap = prevCap;
}
