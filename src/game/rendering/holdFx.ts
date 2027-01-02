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
import { LANE_COUNT } from '../types';
import type { StemId } from '../types';
import { HighwayGeometry, LaneLayoutCache, RECEPTOR_BACK_DEPTH, halfWidthAtDepth } from './geometry';
import {
  drawReceptorFace,
  emptyReceptorShape,
  receptorPath,
  setReceptorShape,
} from './paint/receptorFace';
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
  /** Which instrument's pad is under it. */
  part: StemId;
  /** 0..1, the pad's bounce after the strike. */
  pop: number;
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
  private shape = emptyReceptorShape();

  constructor(private createSurface: (w: number, h: number) => Surface) {}

  /** Drops the cached sprites (the GPU can discard them). */
  invalidate(): void {
    this.sprites.clear();
  }

  draw(ctx: Ctx, g: HighwayGeometry, layout: LaneLayoutCache, hold: LaneHold, frame: HoldFrame): void {
    if (this.geom !== g) {
      this.geom = g;
      this.sprites.clear();
    }
    const pulse = frame.motion ? 0.5 + 0.5 * Math.sin(frame.clock * 14 + hold.lane * 1.7) : 0.5;
    if (frame.waiting) this.drawWaiting(ctx, g, layout, hold, frame, pulse);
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

    // 2. Latched pad: the receptor itself, lit, with its own shape and finish
    const drop = 2.2 * u;
    const shape = setReceptorShape(this.shape, g, layout, lane, true, hold.pop);
    receptorPath(ctx, hold.part, shape);
    ctx.fillStyle = laneRgba(lane, 0.94);
    ctx.fill();
    ctx.globalAlpha = 0.18 + 0.2 * pulse;
    ctx.fillStyle = '#F4F2ED';
    ctx.fill();
    ctx.globalAlpha = 1;
    drawReceptorFace(ctx, hold.part, shape, layout.receptorMidHalf, true, u, laneRgba(lane, 1));

    // 3. Chevrons streaming down the tail into the pad
    if (frame.motion) {
      const from = Math.max(0.55, hold.tailDepth);
      const span = RECEPTOR_BACK_DEPTH - from;
      if (span > 0.04) {
        ctx.lineWidth = Math.max(1.2, 2.6 * u);
        ctx.lineCap = 'round';
        const laneFrac = (lane + 0.5) / LANE_COUNT;
        for (let i = 0; i < CHEVRONS; i++) {
          const p = (frame.clock * 1.9 + i / CHEVRONS) % 1;
          const depth = from + span * p;
          const half = halfWidthAtDepth(g, depth);
          const x = g.centerX - half + laneFrac * half * 2;
          const y = g.topY + depth * g.depthSpan;
          const reach = ((half * 2) / LANE_COUNT) * 0.12;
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
    // The guitar's saddle is already there; a second bar would cross out the pick.
    if (hold.part !== 'guitar') ctx.fillRect(cx - laneW * 0.3, g.judgeY + drop - 1.4 * u, laneW * 0.6, Math.max(1.6, 2.8 * u));

    // 5. Rim: a dark track that fills with the carried share, up both sides
    setReceptorShape(shape, g, layout, lane, true, hold.pop, 1);
    receptorPath(ctx, hold.part, shape);
    ctx.lineWidth = Math.max(2, 3.4 * u);
    ctx.strokeStyle = darkRgba(0.8);
    ctx.stroke();
    const share = Math.max(0, Math.min(1, hold.progress));
    if (share > 0) {
      const reach = Math.max(2, 3 * u);
      const tall = shape.frontY - shape.backY + reach * 2;
      const halfW = shape.frontHalfW + reach * 2;
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        Math.min(shape.backCx, shape.frontCx) - halfW,
        shape.frontY + reach - tall * share,
        Math.abs(shape.frontCx - shape.backCx) + halfW * 2,
        tall * share
      );
      ctx.clip();
      receptorPath(ctx, hold.part, shape);
      ctx.lineWidth = Math.max(1.6, 2.8 * u);
      ctx.strokeStyle = whiteRgba(0.98);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawWaiting(
    ctx: Ctx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    hold: LaneHold,
    frame: HoldFrame,
    pulse: number
  ): void {
    const { lane } = hold;
    const u = g.unitScale;
    const cx = layout.judgeCenters[lane];

    receptorPath(ctx, hold.part, setReceptorShape(this.shape, g, layout, lane, false, 0));
    ctx.fillStyle = laneRgba(lane, 0.3 + 0.3 * pulse);
    ctx.fill();
    receptorPath(ctx, hold.part, setReceptorShape(this.shape, g, layout, lane, false, 0, 1 + pulse));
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

  private laneSprites(g: HighwayGeometry, layout: LaneLayoutCache, lane: number): LaneSprites {
    let found = this.sprites.get(lane);
    if (found) return found;

    const laneFrac = (lane + 0.5) / LANE_COUNT;
    const top = g.judgeY - g.depthSpan * BEAM_LENGTH;
    const topDepth = 1 - BEAM_LENGTH;
    const centerAt = (half: number) => g.centerX - half + laneFrac * half * 2;
    const topHalfSpan = halfWidthAtDepth(g, topDepth);
    const topCx = centerAt(topHalfSpan);
    const botCx = centerAt(g.judgeHalfW);
    const topLane = (topHalfSpan * 2) / LANE_COUNT;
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
