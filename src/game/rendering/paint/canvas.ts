/** Canvas types and the small path helpers shared by the highway paint modules. */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry } from '../geometry';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type AnyCanvasCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type SurfaceFactory = (w: number, h: number) => AnyCanvas;

export function createFallbackSurface(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  }
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

export function get2dCtx(canvas: AnyCanvas, alpha = true): AnyCanvasCtx | null {
  return canvas.getContext('2d', { alpha }) as AnyCanvasCtx | null;
}

/** Starts a new path holding one quad with a level top and a level bottom edge. */
export function trapezoidQuadPath(
  ctx: AnyCanvasCtx,
  topLeftX: number,
  topRightX: number,
  topY: number,
  bottomLeftX: number,
  bottomRightX: number,
  bottomY: number
): void {
  ctx.beginPath();
  ctx.moveTo(topLeftX, topY);
  ctx.lineTo(topRightX, topY);
  ctx.lineTo(bottomRightX, bottomY);
  ctx.lineTo(bottomLeftX, bottomY);
  ctx.closePath();
}

/** Strokes one straight segment. */
export function strokeSegment(
  ctx: AnyCanvasCtx,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  style: string,
  width: number
): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = style;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** Half-width of the highway on a given screen row. */
export function halfSpanAtY(g: HighwayGeometry, y: number): number {
  return g.topHalfW + ((y - g.topY) / g.depthSpan) * g.halfWDiff;
}

/** Centre of a lane on a row where the highway's half-width is `halfSpan`. */
export function laneCenterX(g: HighwayGeometry, halfSpan: number, lane: number): number {
  const laneFrac = (lane + 0.5) / LANE_COUNT;
  return g.centerX - halfSpan + laneFrac * halfSpan * 2;
}
