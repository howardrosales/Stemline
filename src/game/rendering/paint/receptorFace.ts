/**
 * The receptor pads, one build per instrument. All four fill the same footprint,
 * so the touch zone and the strike position are identical.
 *
 *   drums   a lugged drum pad with its head
 *   bass    a thick rounded pad
 *   guitar  brass binding, fret wire and pearl dot
 *   piano   a lacquer key with an ivory lip
 */
import type { StemId } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';

export interface ReceptorShape {
  backCx: number;
  frontCx: number;
  backHalfW: number;
  frontHalfW: number;
  backY: number;
  frontY: number;
}

/**
 * Where a lane's pad sits right now. The resting pad, the held pad, the ripple
 * and the rim over a passing sustain all start from this, so they never drift
 * apart. `margin` is how far outside the housing the outline runs (the outer
 * rim is 1), in the same units for every part.
 */
export function setReceptorShape(
  out: ReceptorShape,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  lane: number,
  pressed: boolean,
  pop: number,
  margin = 0
): ReceptorShape {
  const u = g.unitScale;
  const popExpand = pop * 2.8 * u * (margin > 0 ? 1 : 0.7);
  const drop = (pressed ? 2.2 : -pop * 1.6) * u;
  out.backCx = layout.receptorBackCx[lane];
  out.frontCx = layout.receptorFrontCx[lane];
  out.backHalfW = layout.receptorBackHalfW + popExpand + 2.5 * u * margin;
  out.frontHalfW = layout.receptorFrontHalfW + popExpand + 3 * u * margin;
  out.backY = g.receptorBackY + drop - 2 * u * margin;
  out.frontY = g.receptorFrontY + drop + 2 * u * margin;
  return out;
}

export function emptyReceptorShape(): ReceptorShape {
  return { backCx: 0, frontCx: 0, backHalfW: 0, frontHalfW: 0, backY: 0, frontY: 0 };
}

/** The pad's outline. Bass is rounded; the others keep square corners. */
export function receptorPath(ctx: AnyCanvasCtx, part: StemId, s: ReceptorShape): void {
  if (part !== 'bass') {
    trapezoidQuadPath(
      ctx,
      s.backCx - s.backHalfW,
      s.backCx + s.backHalfW,
      s.backY,
      s.frontCx - s.frontHalfW,
      s.frontCx + s.frontHalfW,
      s.frontY
    );
    return;
  }
  const r = (s.frontY - s.backY) * 0.42;
  ctx.beginPath();
  ctx.moveTo(s.backCx, s.backY);
  ctx.arcTo(s.backCx + s.backHalfW, s.backY, s.frontCx + s.frontHalfW, s.frontY, r);
  ctx.arcTo(s.frontCx + s.frontHalfW, s.frontY, s.frontCx - s.frontHalfW, s.frontY, r);
  ctx.arcTo(s.frontCx - s.frontHalfW, s.frontY, s.backCx - s.backHalfW, s.backY, r);
  ctx.arcTo(s.backCx - s.backHalfW, s.backY, s.backCx + s.backHalfW, s.backY, r);
  ctx.closePath();
}

/** Details over the filled and outlined housing. */
export function drawReceptorFace(
  ctx: AnyCanvasCtx,
  part: StemId,
  s: ReceptorShape,
  midHalf: number,
  pressed: boolean,
  u: number,
  laneTint: string
): void {
  const cx = (s.backCx + s.frontCx) / 2;
  const cy = (s.backY + s.frontY) / 2;
  const depth = s.frontY - s.backY;
  const ink = pressed ? 'rgba(11,13,16,0.6)' : null;

  if (part === 'drums') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, midHalf * 1.45, depth * 0.33, 0, 0, Math.PI * 2);
    ctx.strokeStyle = ink ?? 'rgba(220,228,238,0.5)';
    ctx.lineWidth = Math.max(1, 2 * u);
    ctx.stroke();
    // Four tension lugs in the corners.
    const lug = Math.max(1.4, 3.2 * u);
    ctx.beginPath();
    for (const [x, y] of [
      [s.backCx - s.backHalfW * 0.82, s.backY + depth * 0.2],
      [s.backCx + s.backHalfW * 0.82, s.backY + depth * 0.2],
      [s.frontCx - s.frontHalfW * 0.84, s.frontY - depth * 0.2],
      [s.frontCx + s.frontHalfW * 0.84, s.frontY - depth * 0.2],
    ]) {
      ctx.moveTo(x + lug, y);
      ctx.arc(x, y, lug, 0, Math.PI * 2);
    }
    ctx.fillStyle = ink ?? '#C9D1DB';
    ctx.fill();
  } else if (part === 'bass') {
    const prevCap = ctx.lineCap;
    ctx.beginPath();
    ctx.moveTo(cx - midHalf, cy);
    ctx.lineTo(cx + midHalf, cy);
    ctx.lineCap = 'round';
    // The wide bar carries the lane's own colour.
    ctx.strokeStyle = ink ?? laneTint;
    ctx.lineWidth = Math.max(2.5, depth * 0.2);
    ctx.stroke();
    ctx.lineCap = prevCap;
  } else if (part === 'guitar') {
    trapezoidQuadPath(
      ctx,
      s.backCx - s.backHalfW * 0.84,
      s.backCx + s.backHalfW * 0.84,
      s.backY + depth * 0.17,
      s.frontCx - s.frontHalfW * 0.86,
      s.frontCx + s.frontHalfW * 0.86,
      s.frontY - depth * 0.17
    );
    ctx.strokeStyle = ink ?? 'rgba(232,186,104,0.75)';
    ctx.lineWidth = Math.max(0.8, 1.3 * u);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - s.frontHalfW * 0.74, cy);
    ctx.lineTo(cx + s.frontHalfW * 0.74, cy);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, depth * 0.17, depth * 0.13, 0, 0, Math.PI * 2);
    ctx.fillStyle = ink ?? '#F6E8C8';
    ctx.fill();
  } else {
    // Ivory lip along the front of the key.
    trapezoidQuadPath(
      ctx,
      cx - s.frontHalfW * 0.96,
      cx + s.frontHalfW * 0.96,
      s.frontY - depth * 0.3,
      s.frontCx - s.frontHalfW * 0.97,
      s.frontCx + s.frontHalfW * 0.97,
      s.frontY - depth * 0.07
    );
    ctx.fillStyle = ink ?? 'rgba(230,226,212,0.85)';
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(s.backCx - s.backHalfW * 0.6, s.backY + depth * 0.1);
    ctx.lineTo(s.backCx - s.backHalfW * 0.3, s.backY + depth * 0.1);
    ctx.lineTo(s.frontCx - s.frontHalfW * 0.54, s.backY + depth * 0.62);
    ctx.lineTo(s.frontCx - s.frontHalfW * 0.84, s.backY + depth * 0.62);
    ctx.closePath();
    ctx.fillStyle = 'rgba(220,236,255,0.17)';
    ctx.fill();
  }
}
