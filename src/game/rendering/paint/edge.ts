/**
 * Shared shape of the road's edges. Every instrument uses the same numbers, so
 * switching parts changes what the road is made of and never where anything is.
 */
import type { HighwayGeometry } from '../geometry';
import type { AnyCanvasCtx } from './canvas';

/** Kerb edges, in road half widths from the centre line. Notes reach about 0.94. */
export const KERB_IN = 0.95;
export const KERB_OUT = 1.085;

/** X of a point `f` half widths from the centre (negative is left) at a road depth. */
export function edgeX(g: HighwayGeometry, depth: number, f: number): number {
  return g.centerX + f * (g.topHalfW + depth * g.halfWDiff);
}

export function depthY(g: HighwayGeometry, depth: number): number {
  return g.topY + depth * g.depthSpan;
}

/**
 * Adds the piece of road between two positions across (`f0`, `f1`) and two
 * depths to the current path. Does not begin or fill it.
 */
export function addStrip(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  f0: number,
  f1: number,
  farDepth: number,
  nearDepth: number
): void {
  const farY = depthY(g, farDepth);
  const nearY = depthY(g, nearDepth);
  ctx.moveTo(edgeX(g, farDepth, f0), farY);
  ctx.lineTo(edgeX(g, farDepth, f1), farY);
  ctx.lineTo(edgeX(g, nearDepth, f1), nearY);
  ctx.lineTo(edgeX(g, nearDepth, f0), nearY);
  ctx.closePath();
}

/** A vertical gradient that fades a colour in from the horizon, like the road itself. */
export function horizonFade(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  rgb: string,
  alpha: number
): CanvasGradient {
  const grad = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
  grad.addColorStop(0, `rgba(${rgb},0)`);
  grad.addColorStop(0.22, `rgba(${rgb},${alpha})`);
  grad.addColorStop(1, `rgba(${rgb},${alpha})`);
  return grad;
}
