/**
 * What a sustain looks like while it is on the judgement line.
 *
 * Everything follows the lane's own perspective:
 *   - the receptor latches down as a solid lit pad (on the guitar, a button
 *     seated in its ferrule, with beads of light running down the string)
 *   - a column of light stands up the lane, so it still reads under a thumb
 *   - the pad glows from its middle and edge, in its own outline
 *   - chevrons stream down the tail into the pad
 *   - the pad's rim traces how much of the sustain has been carried
 * A sustain waiting for its finger shows a pulsing rim and arrows pointing down.
 *
 * Mobile budget: the beam is a sprite built once per instrument, lane and size;
 * per frame it is one blit and a few fills and strokes. No shadowBlur or filters.
 */
import { LANE_COUNT } from '../types';
import type { StemId } from '../types';
import { HighwayGeometry, LaneLayoutCache, RECEPTOR_BACK_DEPTH, halfWidthAtDepth } from './geometry';
import {
  drawReceptorFace,
  emptyReceptorShape,
  guitarFerrule,
  padTop,
  receptorPath,
  setReceptorShape,
} from './paint/receptorFace';
import { drawPadCore, drawPadHalo } from './paint/padLight';
import { drawFerrule } from './paint/guitarBridge';
import { GEM_TILT, PEARL, gemPath } from './paint/guitarShape';
import { darkRgba, laneRgba, whiteRgba } from './palette';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Height of the light column, as a share of the highway's length. */
const BEAM_LENGTH = 0.34;
const CHEVRONS = 4;
/** How far outside a drum's hoop its progress track runs. */
const DRUM_TRACK = 2.4;

interface LaneSprites {
  beam: Surface;
  beamX: number;
  beamY: number;
  beamW: number;
  beamH: number;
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
  private sprites = new Map<string, LaneSprites>();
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
    const sprites = this.laneSprites(g, layout, hold.part, lane);
    const guitar = hold.part === 'guitar';

    // 1. Light column (additive, so it glows over the road instead of hiding it)
    ctx.globalCompositeOperation = 'lighter';
    // The neck stays wood under a held string, so its column is fainter.
    ctx.globalAlpha = guitar ? 0.34 + 0.14 * pulse : 0.62 + 0.22 * pulse;
    ctx.drawImage(sprites.beam, sprites.beamX, sprites.beamY, sprites.beamW, sprites.beamH);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // 2. Latched pad: the receptor itself, lit, with its own shape and finish
    const shape = setReceptorShape(this.shape, g, layout, lane, true, hold.pop);
    if (guitar) {
      drawFerrule(ctx, g, guitarFerrule(shape), lane, true, 1, 0);
    } else {
      receptorPath(ctx, hold.part, shape);
      ctx.fillStyle = laneRgba(lane, 0.94);
      ctx.fill();
      ctx.globalAlpha = 0.1 + 0.14 * pulse;
      ctx.fillStyle = '#F4F2ED';
      ctx.fill();
      ctx.globalAlpha = 1;
      drawReceptorFace(ctx, hold.part, shape, layout.receptorMidHalf, true, u, laneRgba(lane, 1));
    }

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
          if (guitar) {
            // A bead of light travelling down the string.
            ctx.globalAlpha = Math.sin(p * Math.PI);
            gemPath(ctx, x, y, reach * 0.62);
            ctx.fillStyle = laneRgba(lane, 0.55);
            ctx.fill();
            gemPath(ctx, x, y, reach * 0.3);
            ctx.fillStyle = PEARL;
            ctx.fill();
            ctx.globalAlpha = 1;
            continue;
          }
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

    // 4. The pad's glow, where the tail is being taken in
    setReceptorShape(shape, g, layout, lane, true, hold.pop);
    drawPadHalo(ctx, hold.part, shape, lane, 0.7 + 0.3 * pulse, u);
    drawPadCore(ctx, hold.part, shape, lane, guitar ? 0.06 + 0.14 * pulse : 0.3 + 0.4 * pulse);

    // 5. Rim: a track that fills with the carried share, up both sides. A drum's
    // runs outside its chrome hoop, which stays in view.
    const drum = hold.part === 'drums';
    setReceptorShape(shape, g, layout, lane, true, hold.pop, drum ? DRUM_TRACK : guitar ? 2 : 1);
    receptorPath(ctx, hold.part, shape);
    ctx.lineWidth = Math.max(2, 3.4 * u);
    ctx.strokeStyle = darkRgba(0.8);
    ctx.stroke();
    const share = Math.max(0, Math.min(1, hold.progress));
    if (share > 0) {
      const reach = Math.max(2, 3 * u);
      const top = padTop(hold.part, shape) - reach;
      // A ring reaches as far below its middle as above it.
      const foot = guitar
        ? (shape.backY + shape.frontY) / 2 + guitarFerrule(shape).rx * GEM_TILT
        : shape.frontY + (shape.frontY - shape.backY) * 0.2;
      const tall = foot + reach - top;
      const halfW = shape.frontHalfW * 1.2 + reach * 2;
      ctx.save();
      ctx.beginPath();
      ctx.rect(
        Math.min(shape.backCx, shape.frontCx) - halfW,
        top + tall * (1 - share),
        Math.abs(shape.frontCx - shape.backCx) + halfW * 2,
        tall * share
      );
      ctx.clip();
      receptorPath(ctx, hold.part, shape);
      ctx.lineWidth = Math.max(1.6, 2.8 * u);
      ctx.strokeStyle = guitar ? PEARL : whiteRgba(0.98);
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
    const top = padTop(hold.part, this.shape);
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
      const y = top - 34 - i * 11 + bob;
      ctx.beginPath();
      ctx.moveTo(cx - reach, y - reach * 0.6);
      ctx.lineTo(cx, y);
      ctx.lineTo(cx + reach, y - reach * 0.6);
      ctx.strokeStyle = i === 0 ? whiteRgba(0.95) : whiteRgba(0.5);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';

    const tagY = top - 14;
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

  private laneSprites(
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    part: StemId,
    lane: number
  ): LaneSprites {
    const key = `${part}:${lane}`;
    let found = this.sprites.get(key);
    if (found) return found;

    const laneFrac = (lane + 0.5) / LANE_COUNT;
    const top = g.judgeY - g.depthSpan * BEAM_LENGTH;
    const topDepth = 1 - BEAM_LENGTH;
    const centerAt = (half: number) => g.centerX - half + laneFrac * half * 2;
    const topHalfSpan = halfWidthAtDepth(g, topDepth);
    const topCx = centerAt(topHalfSpan);
    const botCx = centerAt(g.judgeHalfW);
    // The column is as wide as the pad it stands on, not as the lane.
    const padShare =
      (layout.receptorBackHalfW + layout.receptorFrontHalfW) / layout.judgeLaneW;
    const fit = part === 'guitar' ? padShare * 0.88 : padShare;
    const topLane = ((topHalfSpan * 2) / LANE_COUNT) * fit;
    const botLane = layout.judgeLaneW * fit;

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
        [1, 0.26],
        [0.64, 0.26],
        [0.28, 0.3],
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

    found = { beam, beamX, beamY, beamW: Math.max(1, beamW), beamH: Math.max(1, beamH) };
    this.sprites.set(key, found);
    return found;
  }
}
