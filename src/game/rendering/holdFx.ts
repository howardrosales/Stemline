/**
 * What a sustain looks like while it is on the judgement line.
 *
 * Everything follows the lane's own perspective:
 *   - the receptor latches down as a solid lit pad
 *   - a column of light stands up the lane, so it still reads under a thumb
 *   - a cutting blade sits where the tail is being consumed
 *   - chevrons stream down the tail into the pad
 *   - the pad's rim traces how much of the sustain has been carried
 * A sustain waiting for its finger shows a pulsing rim and arrows pointing down.
 *
 * Mobile budget: the beam and blade are sprites built once per lane and size;
 * per frame it is a few blits, fills and strokes. No shadowBlur or filters.
 */
import { HighwayGeometry, LaneLayoutCache, halfWidthAtDepth } from './geometry';
import { darkRgba, laneRgba, whiteRgba } from './palette';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Height of the light column, as a share of the highway's length. */
const BEAM_LENGTH = 0.34;
const CHEVRONS = 4;

interface LaneSprites {
  beam: Surface;
  beamX: number;
  beamY: number;
  beamW: number;
  beamH: number;
  blade: Surface;
}

export interface LaneHold {
  lane: number;
  /** 0..1 of the charted sustain already past the line. */
  progress: number;
  /** Depth of the far end of the tail (0 = horizon, 1 = judgement line). */
  tailDepth: number;
}

export interface HoldFrame {
  /** Seconds, advancing only while the song runs. */
  clock: number;
  /** No finger is on it: ask for one. */
  waiting: boolean;
  motion: boolean;
}

export class HoldFx {
  private sprites = new Map<number, LaneSprites>();
  private geom: HighwayGeometry | null = null;
  private laneCount = 0;

  constructor(private createSurface: (w: number, h: number) => Surface) {}

  /** Drops the cached sprites (the GPU can discard them). */
  invalidate(): void {
    this.sprites.clear();
  }

  draw(ctx: Ctx, g: HighwayGeometry, layout: LaneLayoutCache, hold: LaneHold, frame: HoldFrame): void {
    if (this.geom !== g || this.laneCount !== layout.laneCount) {
      this.geom = g;
      this.laneCount = layout.laneCount;
      this.sprites.clear();
    }
    const pulse = frame.motion ? 0.5 + 0.5 * Math.sin(frame.clock * 14 + hold.lane * 1.7) : 0.5;
    if (frame.waiting) this.drawWaiting(ctx, g, layout, hold.lane, frame, pulse);
    else this.drawHeld(ctx, g, layout, hold, frame, pulse);
  }

  private drawHeld(
    ctx: Ctx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    hold: LaneHold,
    frame: HoldFrame,
    pulse: number
  ): void {
    const { lane } = hold;
    const u = g.unitScale;
    const sprites = this.laneSprites(g, layout, lane);
    const cx = layout.judgeCenters[lane];
    const laneW = layout.judgeLaneW;

    // 1. Light column (additive, so it glows over the road instead of hiding it)
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.62 + 0.22 * pulse;
    ctx.drawImage(sprites.beam, sprites.beamX, sprites.beamY, sprites.beamW, sprites.beamH);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // 2. Latched pad: the receptor itself, pushed down and lit
    const drop = 2.4 * u;
    this.padPath(ctx, g, layout, lane, 0, drop);
    ctx.fillStyle = laneRgba(lane, 0.94);
    ctx.fill();
    this.padPath(ctx, g, layout, lane, -0.24, drop);
    ctx.fillStyle = whiteRgba(0.3 + 0.22 * pulse);
    ctx.fill();

    // 3. Chevrons streaming down the tail into the pad
    if (frame.motion) {
      const from = Math.max(0.55, hold.tailDepth);
      const span = 1 - from;
      if (span > 0.04) {
        ctx.lineWidth = Math.max(1.2, 2.6 * u);
        ctx.lineCap = 'round';
        const laneFrac = (lane + 0.5) / layout.laneCount;
        for (let i = 0; i < CHEVRONS; i++) {
          const p = (frame.clock * 1.9 + i / CHEVRONS) % 1;
          const depth = from + span * p;
          const half = halfWidthAtDepth(g, depth);
          const x = g.centerX - half + laneFrac * half * 2;
          const y = g.topY + depth * g.depthSpan;
          const reach = ((half * 2) / layout.laneCount) * 0.12;
          ctx.beginPath();
          ctx.moveTo(x - reach, y - reach * 0.7);
          ctx.lineTo(x, y);
          ctx.lineTo(x + reach, y - reach * 0.7);
          ctx.strokeStyle = whiteRgba(0.85 * Math.sin(p * Math.PI));
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
      }
    }

    // 4. Cutting blade where the tail meets the line
    const bladeW = laneW * (1.02 + 0.08 * pulse);
    const bladeH = (24 + 8 * pulse) * u;
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(sprites.blade, cx - bladeW / 2, g.judgeY + drop - bladeH / 2, bladeW, bladeH);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = whiteRgba(0.96);
    ctx.fillRect(cx - laneW * 0.3, g.judgeY + drop - 1.4 * u, laneW * 0.6, Math.max(1.6, 2.8 * u));

    // 5. Rim: a faint track, then the carried share traced over it
    this.padPath(ctx, g, layout, lane, 0.12, drop);
    ctx.lineWidth = Math.max(1.6, 3.4 * u);
    ctx.strokeStyle = darkRgba(0.75);
    ctx.stroke();
    this.traceRim(ctx, g, layout, lane, drop, hold.progress);
    ctx.lineWidth = Math.max(1.4, 2.8 * u);
    ctx.strokeStyle = whiteRgba(0.98);
    ctx.stroke();
  }

  private drawWaiting(
    ctx: Ctx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    lane: number,
    frame: HoldFrame,
    pulse: number
  ): void {
    const u = g.unitScale;
    const cx = layout.judgeCenters[lane];

    this.padPath(ctx, g, layout, lane, 0, 0);
    ctx.fillStyle = laneRgba(lane, 0.3 + 0.3 * pulse);
    ctx.fill();
    this.padPath(ctx, g, layout, lane, 0.1 + 0.08 * pulse, 0);
    ctx.lineWidth = Math.max(1.6, 3 * u);
    ctx.strokeStyle = whiteRgba(0.6 + 0.4 * pulse);
    ctx.stroke();

    // Two arrows dropping onto the pad.
    const bob = frame.motion ? pulse * 5 : 0;
    const reach = Math.max(9, layout.judgeLaneW * 0.14);
    ctx.lineWidth = Math.max(2, 3.5 * u);
    ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) {
      const y = g.receptorBackY - 34 - i * 11 + bob;
      ctx.beginPath();
      ctx.moveTo(cx - reach, y - reach * 0.6);
      ctx.lineTo(cx, y);
      ctx.lineTo(cx + reach, y - reach * 0.6);
      ctx.strokeStyle = i === 0 ? whiteRgba(0.95) : whiteRgba(0.5);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';

    const tagY = g.receptorBackY - 14;
    ctx.fillStyle = darkRgba(0.9);
    ctx.fillRect(cx - 23, tagY - 9, 46, 18);
    ctx.fillStyle = laneRgba(lane, 1);
    ctx.fillRect(cx - 23, tagY + 7, 46, 2);
    ctx.font = '600 11px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#F4F2ED';
    ctx.fillText('HOLD', cx, tagY);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }

  /** Corners of the receptor, grown (or shrunk) by a share of its size. */
  private padCorners(g: HighwayGeometry, layout: LaneLayoutCache, lane: number, grow: number, drop: number) {
    const midY = g.receptorMidY + drop;
    const halfH = ((g.receptorFrontY - g.receptorBackY) / 2) * (1 + grow);
    const backCx = layout.receptorBackCx[lane];
    const frontCx = layout.receptorFrontCx[lane];
    const backHalf = layout.receptorBackHalfW * (1 + grow * 0.6);
    const frontHalf = layout.receptorFrontHalfW * (1 + grow * 0.6);
    return {
      backY: midY - halfH,
      frontY: midY + halfH,
      backL: backCx - backHalf,
      backR: backCx + backHalf,
      frontL: frontCx - frontHalf,
      frontR: frontCx + frontHalf,
    };
  }

  private padPath(ctx: Ctx, g: HighwayGeometry, layout: LaneLayoutCache, lane: number, grow: number, drop: number): void {
    const c = this.padCorners(g, layout, lane, grow, drop);
    ctx.beginPath();
    ctx.moveTo(c.backL, c.backY);
    ctx.lineTo(c.backR, c.backY);
    ctx.lineTo(c.frontR, c.frontY);
    ctx.lineTo(c.frontL, c.frontY);
    ctx.closePath();
  }

  /** The first `share` of the rim, clockwise from the middle of the far edge. */
  private traceRim(
    ctx: Ctx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    lane: number,
    drop: number,
    share: number
  ): void {
    const c = this.padCorners(g, layout, lane, 0.12, drop);
    const midX = (c.backL + c.backR) / 2;
    const xs = [midX, c.backR, c.frontR, c.frontL, c.backL, midX];
    const ys = [c.backY, c.backY, c.frontY, c.frontY, c.backY, c.backY];
    let total = 0;
    for (let i = 1; i < xs.length; i++) total += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
    let left = total * Math.max(0, Math.min(1, share));
    ctx.beginPath();
    ctx.moveTo(xs[0], ys[0]);
    for (let i = 1; i < xs.length && left > 0; i++) {
      const length = Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
      const t = length > 0 ? Math.min(1, left / length) : 1;
      ctx.lineTo(xs[i - 1] + (xs[i] - xs[i - 1]) * t, ys[i - 1] + (ys[i] - ys[i - 1]) * t);
      left -= length;
    }
  }

  private laneSprites(g: HighwayGeometry, layout: LaneLayoutCache, lane: number): LaneSprites {
    let found = this.sprites.get(lane);
    if (found) return found;

    const laneFrac = (lane + 0.5) / layout.laneCount;
    const top = g.judgeY - g.depthSpan * BEAM_LENGTH;
    const topDepth = 1 - BEAM_LENGTH;
    const centerAt = (half: number) => g.centerX - half + laneFrac * half * 2;
    const topHalfSpan = halfWidthAtDepth(g, topDepth);
    const topCx = centerAt(topHalfSpan);
    const botCx = centerAt(g.judgeHalfW);
    const topLane = (topHalfSpan * 2) / layout.laneCount;
    const botLane = layout.judgeLaneW;

    const beamX = Math.floor(Math.min(topCx - topLane / 2, botCx - botLane / 2));
    const beamY = Math.floor(top);
    const beamW = Math.ceil(Math.max(topCx + topLane / 2, botCx + botLane / 2)) - beamX;
    const beamH = Math.ceil(g.judgeY) - beamY;

    // A soft gradient loses nothing at 1x, and costs a quarter of the fill on phones.
    const beam = this.createSurface(Math.max(1, beamW), Math.max(1, beamH));
    const b = beam.getContext('2d') as Ctx | null;
    if (b) {
      b.setTransform(1, 0, 0, 1, -beamX, -beamY);
      for (const [width, strength] of [
        [0.8, 0.26],
        [0.5, 0.26],
        [0.22, 0.3],
      ] as const) {
        const grad = b.createLinearGradient(0, top, 0, g.judgeY);
        grad.addColorStop(0, laneRgba(lane, 0));
        grad.addColorStop(0.55, laneRgba(lane, strength * 0.5));
        grad.addColorStop(1, laneRgba(lane, strength));
        b.fillStyle = grad;
        b.beginPath();
        b.moveTo(topCx - (topLane * width) / 2, top);
        b.lineTo(topCx + (topLane * width) / 2, top);
        b.lineTo(botCx + (botLane * width) / 2, g.judgeY);
        b.lineTo(botCx - (botLane * width) / 2, g.judgeY);
        b.closePath();
        b.fill();
      }
    }

    // A flare that tapers to points, drawn as stacked slivers so it has no oval outline.
    const blade = this.createSurface(128, 32);
    const c = blade.getContext('2d') as Ctx | null;
    if (c) {
      for (const [half, alpha] of [
        [15, 0.14],
        [9, 0.24],
        [5, 0.42],
        [2, 0.85],
      ] as const) {
        const grad = c.createLinearGradient(0, 0, 128, 0);
        grad.addColorStop(0, laneRgba(lane, 0));
        grad.addColorStop(0.25, laneRgba(lane, alpha));
        grad.addColorStop(0.75, laneRgba(lane, alpha));
        grad.addColorStop(1, laneRgba(lane, 0));
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(0, 16);
        c.lineTo(32, 16 - half);
        c.lineTo(96, 16 - half);
        c.lineTo(128, 16);
        c.lineTo(96, 16 + half);
        c.lineTo(32, 16 + half);
        c.closePath();
        c.fill();
      }
    }

    found = { beam, beamX, beamY, beamW: Math.max(1, beamW), beamH: Math.max(1, beamH), blade };
    this.sprites.set(lane, found);
    return found;
  }
}
