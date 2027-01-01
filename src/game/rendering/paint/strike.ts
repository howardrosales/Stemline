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
  hardware: 'bolts' | 'slots' | 'pins' | 'felt';
}

const MOUNTS: Record<StemId, Mount> = {
  drums: { face: ['#3A4049', '#15181D'], lip: 'rgba(214,222,232,0.6)', hardware: 'bolts' },
  bass: { face: ['#1D1940', '#0B0A18'], lip: 'rgba(139,124,255,0.65)', hardware: 'slots' },
  guitar: { face: ['#46291A', '#1A0F0A'], lip: 'rgba(232,186,104,0.7)', hardware: 'pins' },
  piano: { face: ['#1A2433', '#05080D'], lip: 'rgba(232,242,255,0.65)', hardware: 'felt' },
};

/** A pool of light at the line, and the instrument's mount for its four pads. */
export function paintStrikeBed(ctx: AnyCanvasCtx, g: HighwayGeometry, stem: StemId, glow: Rgb): void {
  const u = g.unitScale;
  const mount = MOUNTS[stem];
  fillBand(ctx, g, 0.8, 1.17, [
    [0, rgba(glow, 0)],
    [0.56, rgba(glow, 0.17)],
    [1, rgba(glow, 0)],
  ]);
  fillBand(ctx, g, BED_FAR, BED_NEAR, [
    [0, mount.face[0]],
    [1, mount.face[1]],
  ]);

  const edge = (depth: number, style: string, width: number) => {
    ctx.beginPath();
    ctx.moveTo(edgeX(g, depth, -KERB_IN), depthY(g, depth));
    ctx.lineTo(edgeX(g, depth, KERB_IN), depthY(g, depth));
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  edge(BED_FAR, mount.lip, Math.max(1, 1.6 * u));
  edge(BED_NEAR, 'rgba(0,0,0,0.75)', Math.max(1.5, 3 * u));
  if (mount.hardware === 'felt') edge(BED_NEAR - 0.012, rgba(glow, 0.5), Math.max(1, 2 * u));

  // Hardware sits in the gaps between pads, and just inside the kerbs.
  const y = depthY(g, 1);
  for (let i = 0; i <= LANE_COUNT; i++) {
    const f = Math.max(-0.915, Math.min(0.915, (i / LANE_COUNT) * 2 - 1));
    const x = edgeX(g, 1, f);
    const r = Math.max(1.4, 3.4 * u);
    ctx.beginPath();
    if (mount.hardware === 'bolts') {
      ctx.arc(x, y - r * 2.2, r, 0, Math.PI * 2);
      ctx.moveTo(x + r, y + r * 2.2);
      ctx.arc(x, y + r * 2.2, r, 0, Math.PI * 2);
      ctx.fillStyle = '#B9C2CE';
    } else if (mount.hardware === 'slots') {
      ctx.rect(x - r * 0.45, y - r * 2.6, r * 0.9, r * 5.2);
      ctx.fillStyle = rgba(glow, 0.9);
    } else if (mount.hardware === 'pins') {
      ctx.arc(x, y, r * 1.15, 0, Math.PI * 2);
      ctx.fillStyle = '#E8BA68';
    } else {
      ctx.rect(x - r * 0.25, y - r * 2.6, r * 0.5, r * 5.2);
      ctx.fillStyle = 'rgba(232,242,255,0.7)';
    }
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
    ctx.globalAlpha = Math.min(1, pulse);
    ctx.fillStyle = this.grad;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
}
