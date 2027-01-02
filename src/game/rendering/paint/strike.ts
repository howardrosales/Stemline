/**
 * The strike zone's surroundings. The mount under the pads and the light on the
 * road are painted once into the cached deck; only the beat pulse is live, and
 * it is a single fill.
 *
 * Nothing here moves along the road, so none of it can be read as a note or a
 * beat line. Positions are the same for every instrument.
 */
import { LANE_COUNT, StemId } from '../../types';
import { Rgb, STEM_THEMES, rgba } from '../atmosphere';
import type { HighwayGeometry } from '../geometry';
import type { AnyCanvasCtx } from './canvas';
import { KERB_IN, addStrip, depthY, edgeX } from './edge';

/** Road depths the pads' mount spans (the pads themselves are 0.962 to 1.038). */
const BED_FAR = 0.94;
const BED_NEAR = 1.062;

/** Fills the road between the kerbs, from `far` to `near`, with a top-to-bottom blend. */
function fillBand(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  far: number,
  near: number,
  stops: ReadonlyArray<readonly [number, string]>
): void {
  const grad = ctx.createLinearGradient(0, depthY(g, far), 0, depthY(g, near));
  for (const [at, color] of stops) grad.addColorStop(at, color);
  ctx.beginPath();
  addStrip(ctx, g, -KERB_IN, KERB_IN, far, near);
  ctx.fillStyle = grad;
  ctx.fill();
}

/** The part's colour spilling from the stage down the road and in off the kerbs. */
export function paintRoadLight(ctx: AnyCanvasCtx, g: HighwayGeometry, glow: Rgb): void {
  fillBand(ctx, g, 0.04, 0.62, [
    [0, rgba(glow, 0)],
    [0.34, rgba(glow, 0.15)],
    [1, rgba(glow, 0)],
  ]);
  for (const [width, alpha] of [
    [0.13, 0.045],
    [0.06, 0.07],
    [0.018, 0.13],
  ] as const) {
    const grad = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    grad.addColorStop(0, rgba(glow, 0));
    grad.addColorStop(0.4, rgba(glow, alpha));
    grad.addColorStop(1, rgba(glow, alpha));
    ctx.fillStyle = grad;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      addStrip(ctx, g, side * (KERB_IN - width), side * KERB_IN, 0.05, g.bottomDepth);
      ctx.fill();
    }
  }
}

interface Mount {
  face: readonly [string, string];
  /** The far edge, which catches the light. */
  lip: string;
}

/** The bass's pad mount, with a slot in each gap between the pads. */
const BASS_MOUNT: Mount = { face: ['#1D1940', '#0B0A18'], lip: 'rgba(139,124,255,0.65)' };

/**
 * A pool of light at the line, and what the four pads sit in: the bass's mount,
 * or the piano's key bed. Drum pads are free-standing; the guitar has its own bridge (guitarBridge.ts).
 */
export function paintStrikeBed(ctx: AnyCanvasCtx, g: HighwayGeometry, stem: StemId, glow: Rgb): void {
  const u = g.unitScale;
  fillBand(ctx, g, 0.8, 1.17, [
    [0, rgba(glow, 0)],
    [0.56, rgba(glow, 0.17)],
    [1, rgba(glow, 0)],
  ]);
  if (stem === 'drums' || stem === 'guitar') return;

  const edge = (depth: number, style: string, width: number) => {
    ctx.beginPath();
    ctx.moveTo(edgeX(g, depth, -KERB_IN), depthY(g, depth));
    ctx.lineTo(edgeX(g, depth, KERB_IN), depthY(g, depth));
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  };

  if (stem === 'piano') {
    // Black lacquer, a felt strip behind the keys and an ivory slip in front.
    fillBand(ctx, g, BED_FAR, BED_NEAR, [
      [0, '#171D29'],
      [1, '#04060A'],
    ]);
    fillBand(ctx, g, BED_FAR, BED_FAR + 0.009, [
      [0, '#8A2C40'],
      [1, '#5C1A2A'],
    ]);
    edge(BED_FAR, 'rgba(232,242,255,0.4)', Math.max(0.8, 1 * u));
    edge(BED_NEAR - 0.007, 'rgba(226,223,212,0.6)', Math.max(1.2, 3 * u));
    edge(BED_NEAR, 'rgba(0,0,0,0.75)', Math.max(1.5, 3 * u));
    return;
  }

  fillBand(ctx, g, BED_FAR, BED_NEAR, [
    [0, BASS_MOUNT.face[0]],
    [1, BASS_MOUNT.face[1]],
  ]);
  edge(BED_FAR, BASS_MOUNT.lip, Math.max(1, 1.6 * u));
  edge(BED_NEAR, 'rgba(0,0,0,0.75)', Math.max(1.5, 3 * u));

  // Hardware sits in the gaps between pads, and just inside the kerbs.
  const y = depthY(g, 1);
  ctx.fillStyle = rgba(glow, 0.9);
  for (let i = 0; i <= LANE_COUNT; i++) {
    const f = Math.max(-0.915, Math.min(0.915, (i / LANE_COUNT) * 2 - 1));
    const x = edgeX(g, 1, f);
    const r = Math.max(1.4, 3.4 * u);
    ctx.beginPath();
    ctx.rect(x - r * 0.45, y - r * 2.6, r * 0.9, r * 5.2);
    ctx.fill();
  }
}

/** The strike zone breathing on the beat. One cached gradient, one fill. */
export class StrikePulse {
  private stem: StemId | null = null;
  private grad: CanvasGradient | null = null;

  /** Call after a resize. */
  markStale(): void {
    this.stem = null;
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, stem: StemId, pulse: number): void {
    if (!(pulse > 0.03)) return;
    const far = 0.88;
    const near = 1.1;
    if (this.stem !== stem || !this.grad) {
      const glow = STEM_THEMES[stem].glow;
      this.grad = ctx.createLinearGradient(0, depthY(g, far), 0, depthY(g, near));
      this.grad.addColorStop(0, rgba(glow, 0));
      this.grad.addColorStop(0.55, rgba(glow, 0.42));
      this.grad.addColorStop(1, rgba(glow, 0));
      this.stem = stem;
    }
    ctx.beginPath();
    addStrip(ctx, g, -KERB_IN, KERB_IN, far, near);
    ctx.globalCompositeOperation = 'lighter';
    // The guitar's neck stays wood on the beat, not gold.
    ctx.globalAlpha = Math.min(1, pulse) * (stem === 'guitar' ? 0.35 : 1);
    ctx.fillStyle = this.grad;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}
