/**
 * The light a pad gives off when it is pressed, struck or held.
 *
 * Both parts of it are built from the pad's own outline, so a drum lights as a
 * disc, the bass as its rounded pad, the guitar as a ring and the piano as a
 * key. Nothing here draws a bar or a flare of its own shape.
 *
 * Flat fills and strokes only, so it stays cheap on phones.
 */
import type { StemId } from '../../types';
import { laneRgba, whiteRgba } from '../palette';
import type { AnyCanvasCtx } from './canvas';
import { DRUM_CHROME_LIGHT, drumHeadPath } from './drumShape';
import { ReceptorShape, drumPadEllipse, emptyReceptorShape, receptorPath } from './receptorFace';

const inner = emptyReceptorShape();

/** The same outline, drawn in toward its own middle. */
function shrink(s: ReceptorShape, k: number): ReceptorShape {
  const cx = (s.backCx + s.frontCx) / 2;
  const cy = (s.backY + s.frontY) / 2;
  inner.backCx = cx + (s.backCx - cx) * k;
  inner.frontCx = cx + (s.frontCx - cx) * k;
  inner.backHalfW = s.backHalfW * k;
  inner.frontHalfW = s.frontHalfW * k;
  inner.backY = cy + (s.backY - cy) * k;
  inner.frontY = cy + (s.frontY - cy) * k;
  return inner;
}

/** Light inside the pad, hottest in the middle. `strength` is 0..1. */
export function drawPadCore(
  ctx: AnyCanvasCtx,
  part: StemId,
  s: ReceptorShape,
  lane: number,
  strength: number
): void {
  if (!(strength > 0.01)) return;
  ctx.globalCompositeOperation = 'lighter';
  receptorPath(ctx, part, shrink(s, 0.86));
  ctx.fillStyle = laneRgba(lane, 0.34 * strength);
  ctx.fill();
  receptorPath(ctx, part, shrink(s, 0.62));
  ctx.fillStyle = whiteRgba(0.2 * strength);
  ctx.fill();
  receptorPath(ctx, part, shrink(s, 0.36));
  ctx.fillStyle = whiteRgba(0.42 * strength);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

/** Width (at full size) and alpha of each ring of the halo, widest first. */
const HALO = [
  [18, 0.1],
  [11, 0.18],
  [5, 0.34],
] as const;

/**
 * A soft glow hugging the pad's edge. A drum then gets its chrome hoop back
 * over the light, so a lit drum still reads as a drum and not a bright disc.
 */
export function drawPadHalo(
  ctx: AnyCanvasCtx,
  part: StemId,
  s: ReceptorShape,
  lane: number,
  strength: number,
  u: number
): void {
  if (!(strength > 0.01)) return;
  ctx.globalCompositeOperation = 'lighter';
  receptorPath(ctx, part, s);
  for (const [width, alpha] of HALO) {
    ctx.lineWidth = width * Math.max(0.6, u);
    ctx.strokeStyle = laneRgba(lane, alpha * Math.min(1, strength));
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  if (part !== 'drums') return;
  const { cx, cy, rx, ry } = drumPadEllipse(s);
  drumHeadPath(ctx, cx, cy, rx + 1.5 * u, ry + 1.2 * u);
  ctx.lineWidth = Math.max(1.4, 3 * u);
  ctx.strokeStyle = DRUM_CHROME_LIGHT;
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = Math.min(1, strength * 1.4);
  ctx.stroke();
  ctx.globalAlpha = prevAlpha;
}
