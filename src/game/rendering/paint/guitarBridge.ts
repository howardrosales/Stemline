/**
 * The guitar's strike zone: the bridge. An ebony plate across the neck, a bone
 * saddle that is the judgement line, the four strings running over it and one
 * nickel ferrule per string for the note to seat in.
 *
 * The ferrules sit on the footprint every instrument shares (receptorFace.ts),
 * so timing and touch are the same as on the other highways.
 */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry } from '../geometry';
import { LANE_PALETTE, laneRgba } from '../palette';
import { AnyCanvasCtx, strokeSegment } from './canvas';
import { KERB_IN, addStrip, depthY, edgeX } from './edge';
import { STRING_GAUGE } from './guitarBoard';
import { GEM_TILT, NICKEL, NICKEL_DARK, NICKEL_LIGHT, drawGemCap, gemPath } from './guitarShape';

/** Road depths the plate spans. The ferrules reach a little past both. */
const PLATE_FAR = 0.968;
const PLATE_NEAR = 1.034;

export interface Ferrule {
  cx: number;
  cy: number;
  rx: number;
}

const laneAt = (lane: number) => ((lane + 0.5) / LANE_COUNT) * 2 - 1;

/** One lane's string between two road depths. */
function stringRun(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  lane: number,
  farDepth: number,
  nearDepth: number
): void {
  const at = laneAt(lane);
  const gauge = STRING_GAUGE[lane] * g.judgeHalfW;
  const x0 = edgeX(g, farDepth, at);
  const y0 = depthY(g, farDepth);
  const x1 = edgeX(g, nearDepth, at);
  const y1 = depthY(g, nearDepth);
  strokeSegment(ctx, x0 + gauge, y0, x1 + gauge, y1, 'rgba(0,0,0,0.6)', Math.max(1, gauge * 2));
  strokeSegment(ctx, x0, y0, x1, y1, '#948E85', Math.max(1, gauge * 1.9));
  strokeSegment(ctx, x0 - gauge * 0.3, y0, x1 - gauge * 0.3, y1, '#E6E3DA', Math.max(0.6, gauge * 0.6));
}

function band(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  far: number,
  near: number,
  style: string
): void {
  ctx.beginPath();
  addStrip(ctx, g, -KERB_IN, KERB_IN, far, near);
  ctx.fillStyle = style;
  ctx.fill();
}

/** The plate, the saddle on the judgement line and the strings over both. */
export function drawBridge(ctx: AnyCanvasCtx, g: HighwayGeometry, duckVisual: number): void {
  const u = g.unitScale;
  band(ctx, g, PLATE_NEAR, PLATE_NEAR + 0.014, 'rgba(0,0,0,0.5)');
  band(ctx, g, PLATE_FAR, PLATE_NEAR, '#130D0A');
  band(ctx, g, PLATE_FAR, PLATE_FAR + 0.007, 'rgba(178,128,92,0.62)');
  band(ctx, g, PLATE_NEAR - 0.006, PLATE_NEAR, 'rgba(118,82,58,0.55)');

  // The bone saddle: the judgement line.
  const x0 = edgeX(g, 1, -KERB_IN);
  const x1 = edgeX(g, 1, KERB_IN);
  const y = g.judgeY;
  const thick = Math.max(2.5, 6 * u);
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * (1 - duckVisual * 0.45);
  strokeSegment(ctx, x0, y + thick * 0.8, x1, y + thick * 0.8, 'rgba(0,0,0,0.65)', thick * 0.7);
  strokeSegment(ctx, x0, y, x1, y, '#DCD2B9', thick);
  strokeSegment(ctx, x0, y - thick * 0.28, x1, y - thick * 0.28, '#FBF7EA', thick * 0.34);
  ctx.globalAlpha = prevAlpha;

  for (let lane = 0; lane < LANE_COUNT; lane++) stringRun(ctx, g, lane, PLATE_FAR, PLATE_NEAR);

  // A screw at each end of the plate.
  for (const side of [-1, 1]) {
    const r = Math.max(1.5, 4.5 * u);
    gemPath(ctx, edgeX(g, 1, side * 0.934), y, r);
    ctx.fillStyle = NICKEL;
    ctx.fill();
    strokeSegment(
      ctx,
      edgeX(g, 1, side * 0.934) - r * 0.6,
      y,
      edgeX(g, 1, side * 0.934) + r * 0.6,
      y,
      NICKEL_DARK,
      Math.max(0.8, 1.2 * u)
    );
  }
}

/** The metal ring and, inside it, the thin band that names the lane. */
export function drawFerruleRing(
  ctx: AnyCanvasCtx,
  f: Ferrule,
  lane: number,
  pressed: boolean,
  u: number,
  duckVisual = 0
): void {
  const ry = f.rx * GEM_TILT;
  const metal = Math.max(2, 5.5 * u);
  // The metal dims with the rest of the road while the part is cut by a miss.
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * (1 - duckVisual * 0.35);

  gemPath(ctx, f.cx, f.cy, f.rx * 0.84);
  ctx.strokeStyle = pressed ? LANE_PALETTE[lane].tailCap : laneRgba(lane, 1 - duckVisual * 0.5);
  ctx.lineWidth = Math.max(1.5, 3.6 * u);
  ctx.stroke();

  gemPath(ctx, f.cx, f.cy, f.rx);
  ctx.strokeStyle = NICKEL;
  ctx.lineWidth = metal;
  ctx.stroke();

  // Stage light catches the near lip.
  ctx.beginPath();
  ctx.ellipse(f.cx, f.cy + metal * 0.2, f.rx, ry, 0, Math.PI * 0.08, Math.PI * 0.92);
  ctx.strokeStyle = NICKEL_LIGHT;
  ctx.lineWidth = metal * 0.4;
  ctx.stroke();
  ctx.globalAlpha = prevAlpha;
}

/**
 * One ferrule. Empty, it is a dark well with the string threaded across it;
 * pressed, a button like the note's sits in it. `light` is what a hit leaves
 * behind, 0..1.
 */
export function drawFerrule(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  f: Ferrule,
  lane: number,
  pressed: boolean,
  light: number,
  duckVisual: number
): void {
  const u = g.unitScale;
  const ry = f.rx * GEM_TILT;

  gemPath(ctx, f.cx, f.cy + 4 * u, f.rx * 1.1);
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fill();

  gemPath(ctx, f.cx, f.cy, f.rx);
  ctx.fillStyle = '#1B110C';
  ctx.fill();

  if (pressed) {
    drawGemCap(ctx, f.cx, f.cy, f.rx, LANE_PALETTE[lane]);
  } else {
    // The string across the well, on the lane's own slant.
    const far = (f.cy - ry - g.topY) / g.depthSpan;
    const near = (f.cy + ry - g.topY) / g.depthSpan;
    stringRun(ctx, g, lane, far, near);
    if (light > 0.08) {
      gemPath(ctx, f.cx, f.cy, f.rx * 0.8);
      ctx.fillStyle = laneRgba(lane, light * 0.72);
      ctx.fill();
    }
  }
  drawFerruleRing(ctx, f, lane, pressed, u, duckVisual);
}
