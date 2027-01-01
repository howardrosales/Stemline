/**
 * The finish on top of a note, one per instrument. It is drawn inside the cap,
 * so a note's colour, size, outline and timing position are the same everywhere.
 *
 *   drums   a struck drumhead ring between two rivets
 *   bass    one thick rounded bar
 *   guitar  a fret wire with a pearl inlay
 *   piano   an ivory key face under a glass glint
 */
import type { StemId } from '../../types';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';

export interface NoteCap {
  backCx: number;
  frontCx: number;
  backHalfW: number;
  frontHalfW: number;
  topY: number;
  height: number;
}

/** A level band of the cap, from `t0` to `t1` down it, `wide` of its width. */
function capBand(
  ctx: AnyCanvasCtx,
  cap: NoteCap,
  t0: number,
  t1: number,
  wide: number,
  style: string
): void {
  const cx0 = cap.backCx + (cap.frontCx - cap.backCx) * t0;
  const cx1 = cap.backCx + (cap.frontCx - cap.backCx) * t1;
  const half0 = (cap.backHalfW + (cap.frontHalfW - cap.backHalfW) * t0) * wide;
  const half1 = (cap.backHalfW + (cap.frontHalfW - cap.backHalfW) * t1) * wide;
  trapezoidQuadPath(
    ctx,
    cx0 - half0,
    cx0 + half0,
    cap.topY + cap.height * t0,
    cx1 - half1,
    cx1 + half1,
    cap.topY + cap.height * t1
  );
  ctx.fillStyle = style;
  ctx.fill();
}

export function drawNoteFace(ctx: AnyCanvasCtx, part: StemId, cap: NoteCap): void {
  const h = cap.height;
  if (h <= 1.2) return;
  // Far-off notes are a few pixels tall: a plain highlight reads better there.
  if (h < 4.5) {
    capBand(ctx, cap, 0.14, 0.44, 0.74, 'rgba(255,255,255,0.34)');
    return;
  }
  const cx = (cap.backCx + cap.frontCx) / 2;
  const cy = cap.topY + h / 2;
  const half = (cap.backHalfW + cap.frontHalfW) / 2;

  if (part === 'drums') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, half * 0.44, h * 0.3, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, h * 0.09);
    ctx.stroke();
    ctx.beginPath();
    for (const side of [-1, 1]) {
      const x = cx + side * half * 0.72;
      ctx.moveTo(x + h * 0.13, cy);
      ctx.arc(x, cy, h * 0.13, 0, Math.PI * 2);
    }
    ctx.fillStyle = '#07090C';
    ctx.fill();
  } else if (part === 'bass') {
    const prevCap = ctx.lineCap;
    ctx.beginPath();
    ctx.moveTo(cx - half * 0.6, cy);
    ctx.lineTo(cx + half * 0.6, cy);
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.62)';
    ctx.lineWidth = h * 0.42;
    ctx.stroke();
    ctx.lineCap = prevCap;
  } else if (part === 'guitar') {
    capBand(ctx, cap, 0.38, 0.5, 0.92, 'rgba(255,244,214,0.9)');
    capBand(ctx, cap, 0.5, 0.62, 0.92, 'rgba(20,10,2,0.55)');
    ctx.beginPath();
    ctx.ellipse(cx, cy, h * 0.3, h * 0.24, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#FFF6E2';
    ctx.fill();
    ctx.strokeStyle = '#07090C';
    ctx.lineWidth = 1;
    ctx.stroke();
  } else {
    capBand(ctx, cap, 0.1, 0.46, 0.88, 'rgba(255,255,255,0.3)');
    capBand(ctx, cap, 0.68, 0.94, 0.9, 'rgba(246,242,228,0.92)');
    // A slanted glint, as on polished lacquer.
    ctx.beginPath();
    ctx.moveTo(cx - half * 0.5, cap.topY + h * 0.08);
    ctx.lineTo(cx - half * 0.26, cap.topY + h * 0.08);
    ctx.lineTo(cx - half * 0.52, cap.topY + h * 0.64);
    ctx.lineTo(cx - half * 0.76, cap.topY + h * 0.64);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
  }
}
