/** Note pass 1: perspective ribbons for sustained notes. */
import { projectTimeToDepth } from '../../engine';
import { LANE_COUNT, StemId } from '../../types';
import {
  HighwayGeometry,
  RECEPTOR_BACK_DEPTH,
  RECEPTOR_FRONT_DEPTH,
  depthToY,
  halfWidthAtDepth,
} from '../geometry';
import {
  HOLD_RIBBON_MISSED,
  LANE_PALETTE,
  MISSED_PALETTE,
  darkRgba,
  whiteRgba,
} from '../palette';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED } from '../protocol';
import { lowerBound } from '../sceneBuilder';
import { bassPadPath } from './bassShape';
import { AnyCanvasCtx, laneCenterX, trapezoidQuadPath } from './canvas';
import { DRUM_TILT, drumHeadPath } from './drumShape';
import { NICKEL, PEARL, gemPath } from './guitarShape';
import type { NoteFrame } from './noteFrame';
import { pianoKeyPath } from './pianoShape';
import type { ActiveHolds } from './sustains';

/** Width of a sustain's bright core, as a share of the ribbon. */
const CORE_WIDTH: Record<StemId, number> = { drums: 0.4, bass: 0.64, guitar: 0.34, piano: 0.4 };
const TAU = Math.PI * 2;

/** The quad from a sustain's tail to its head, widened by `pad` on each side. */
function ribbonPath(
  ctx: AnyCanvasCtx,
  tailX: number,
  tailHalfW: number,
  tailY: number,
  headX: number,
  headHalfW: number,
  headY: number,
  pad = 0
): void {
  trapezoidQuadPath(
    ctx,
    tailX - tailHalfW - pad,
    tailX + tailHalfW + pad,
    tailY,
    headX - headHalfW - pad,
    headX + headHalfW + pad,
    headY
  );
}

function fillWithAlpha(
  ctx: AnyCanvasCtx,
  style: string | CanvasGradient,
  alpha: number
): void {
  ctx.fillStyle = style;
  ctx.globalAlpha = alpha;
  ctx.fill();
  ctx.globalAlpha = 1;
}

export class HoldRibbons {
  /** Bit per lane where a ribbon that is not being held crosses the pad, as of the last `draw`. */
  overPads = 0;

  // Horizon-fade gradients, rebuilt only on resize.
  private darkGrad: CanvasGradient | null = null;
  private coreGrad: CanvasGradient | null = null;
  private missedGrad: CanvasGradient | null = null;
  private laneGrads: CanvasGradient[] = [];

  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    const fadeEndY = g.topY + g.depthSpan * 0.28;
    const fadeIn = (from: string, to: string): CanvasGradient => {
      const grad = ctx.createLinearGradient(0, g.topY, 0, fadeEndY);
      grad.addColorStop(0, from);
      grad.addColorStop(1, to);
      return grad;
    };

    this.darkGrad = fadeIn('rgba(7, 9, 12, 0)', 'rgba(7, 9, 12, 0.72)');
    this.coreGrad = fadeIn('rgba(244, 242, 237, 0)', 'rgba(244, 242, 237, 1)');
    this.missedGrad = fadeIn('rgba(82, 88, 102, 0)', 'rgba(82, 88, 102, 1)');
    this.laneGrads = LANE_PALETTE.map((pal) => {
      const [r, gr, b] = pal.rgb;
      return fadeIn(`rgba(${r},${gr},${b},0)`, `rgba(${r},${gr},${b},1)`);
    });
  }

  /**
   * Draws every sustain in view and records the held ones in `holds`.
   * O(log H + K) via max-tail prefix binary search.
   */
  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: NoteFrame, holds: ActiveHolds): void {
    const { stem, songTime, lookahead, maxSearchTime } = frame;
    this.overPads = 0;
    if (stem.holdCount === 0) return;
    const q = g.perspectiveRatio;

    let h = lowerBound(stem.holdMaxTailPrefix, songTime - 1.2, stem.holdCount);
    for (; h < stem.holdCount; h++) {
      if (stem.holdSpotTimes[h] > maxSearchTime) break;
      const tailTime = stem.holdTailTimes[h];
      if (tailTime < songTime - 1.2) continue;

      const ni = stem.holdNoteIndices[h];
      const status = frame.isTitle ? 0 : frame.statuses[ni];
      if (status === NOTE_HIT) continue;

      const spotTime = stem.spotTimes[ni];
      const effLane = stem.rawLanes[ni];
      // A held tail drains into the receptor, however early it was struck.
      const headTime = status === NOTE_HOLDING ? songTime : spotTime;
      if (status === NOTE_HOLDING) {
        holds.mask |= 1 << effLane;
        holds.start[effLane] = spotTime;
        holds.end[effLane] = tailTime;
        holds.tail[effLane] = projectTimeToDepth(tailTime, songTime, lookahead, q);
      }

      const headDepth = projectTimeToDepth(headTime, songTime, lookahead, q);
      const tailDepth = projectTimeToDepth(tailTime, songTime, lookahead, q);
      if (headDepth < -0.02 || tailDepth > g.exitCullDepth) continue;

      this.drawRibbon(
        ctx,
        g,
        frame,
        effLane,
        status,
        frame.dropped[ni] === 1,
        headDepth,
        tailDepth
      );
    }
  }

  /**
   * The held string ringing: two mirrored standing waves that meet at both ends
   * of what is left, the way a plucked string blurs into a spindle.
   */
  private drawVibration(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: NoteFrame,
    lane: number,
    headDepth: number,
    tailDepth: number
  ): void {
    const steps = 40;
    const beat = Math.sin(frame.songTime * 38);
    ctx.beginPath();
    for (const side of [-1, 1]) {
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const depth = tailDepth + (headDepth - tailDepth) * t;
        const half = halfWidthAtDepth(g, depth);
        const swing =
          ((half * 2) / LANE_COUNT) *
          0.1 *
          side *
          Math.sin(Math.PI * t) *
          (0.72 * Math.sin(t * TAU * 2 - frame.songTime * 17) + 0.28 * beat);
        const x = laneCenterX(g, half, lane) + swing;
        if (i === 0) ctx.moveTo(x, depthToY(g, depth));
        else ctx.lineTo(x, depthToY(g, depth));
      }
    }
    ctx.strokeStyle = LANE_PALETTE[lane].tailCap;
    ctx.globalAlpha = 0.9 * frame.stageAlpha;
    ctx.lineWidth = Math.max(1.2, 3 * g.unitScale);
    ctx.stroke();
    ctx.strokeStyle = PEARL;
    ctx.lineWidth = Math.max(0.6, 1.1 * g.unitScale);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  private drawRibbon(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: NoteFrame,
    lane: number,
    status: number,
    dropped: boolean,
    headDepth: number,
    tailDepth: number
  ): void {
    // A sustain that is held, or was, plugs into the far edge of its pad and
    // goes no further: what was played is gone, and the pad is left clear.
    const consumed = dropped || status === NOTE_HOLDING;
    const headLimit = consumed ? RECEPTOR_BACK_DEPTH : g.exitCullDepth;
    const clampedHead = headDepth > headLimit ? headLimit : headDepth;
    const clampedTail = tailDepth < 0 ? 0 : tailDepth;
    if (clampedHead <= clampedTail) return;
    if (!consumed && clampedHead > RECEPTOR_BACK_DEPTH && clampedTail < RECEPTOR_FRONT_DEPTH) {
      this.overPads |= 1 << lane;
    }

    const { stageAlpha, dimFactor } = frame;
    const u = g.unitScale;
    const headHalfSpanW = halfWidthAtDepth(g, clampedHead);
    const tailHalfSpanW = halfWidthAtDepth(g, clampedTail);
    const headX = laneCenterX(g, headHalfSpanW, lane);
    const tailX = laneCenterX(g, tailHalfSpanW, lane);
    const headY = depthToY(g, clampedHead);
    const tailY = depthToY(g, clampedTail);

    // A guitar sustain is its string lit up, so it is slimmer than the others.
    const isString = frame.part === 'guitar';
    const headHalfW = ((headHalfSpanW * 2) / LANE_COUNT) * (isString ? 0.07 : 0.15);
    const tailHalfW = ((tailHalfSpanW * 2) / LANE_COUNT) * (isString ? 0.065 : 0.14);

    const isHolding = status === NOTE_HOLDING;
    const isMissed = status === NOTE_MISSED;
    const alpha = stageAlpha * (isHolding ? 0.94 : isMissed ? 0.45 : 0.80 * dimFactor);
    const crossesHorizon = clampedTail < 0.28;

    // Dark outer casing
    ribbonPath(ctx, tailX, tailHalfW, tailY, headX, headHalfW, headY, 1.5 * u);
    if (crossesHorizon && this.darkGrad) {
      fillWithAlpha(ctx, this.darkGrad, alpha);
    } else {
      ctx.fillStyle = darkRgba(alpha * 0.72);
      ctx.fill();
    }

    // Saturated perspective ribbon
    ribbonPath(ctx, tailX, tailHalfW, tailY, headX, headHalfW, headY);
    const laneGrad = crossesHorizon ? (isMissed ? this.missedGrad : this.laneGrads[lane]) : null;
    fillWithAlpha(
      ctx,
      laneGrad ?? (isMissed ? HOLD_RIBBON_MISSED : LANE_PALETTE[lane].base),
      alpha
    );

    // Inner bright core ribbon: a fat one for bass, a fine string for guitar.
    const core = CORE_WIDTH[frame.part];
    ribbonPath(ctx, tailX, tailHalfW * core, tailY, headX, headHalfW * core, headY);
    const coreAlpha = isHolding
      ? 0.78 * stageAlpha
      : isMissed
        ? 0.08 * stageAlpha
        : 0.38 * dimFactor * stageAlpha;
    if (crossesHorizon && this.coreGrad) {
      fillWithAlpha(ctx, this.coreGrad, coreAlpha);
    } else {
      ctx.fillStyle = whiteRgba(coreAlpha);
      ctx.fill();
    }

    if (isString && isHolding) this.drawVibration(ctx, g, frame, lane, clampedHead, clampedTail);

    // Crisp 3D tail cap
    if (tailDepth >= 0.01 && tailDepth <= g.exitCullDepth) {
      const tailScale = tailHalfSpanW * g.invJudgeHalfW;
      const capFade = tailDepth < 0.28 ? tailDepth / 0.28 : 1;
      const capH = Math.max(1.2, 4.5 * tailScale * u);
      if (frame.part === 'drums') {
        drumHeadPath(ctx, tailX, tailY, tailHalfW * 1.25, tailHalfW * 1.25 * DRUM_TILT);
      } else if (frame.part === 'bass') {
        const half = tailHalfW * 1.2;
        bassPadPath(ctx, tailX, half, tailY - capH, tailX, half, tailY + capH * 0.6);
      } else if (isString) {
        gemPath(ctx, tailX, tailY, tailHalfW * 1.9);
      } else {
        const half = tailHalfW * 1.15;
        pianoKeyPath(ctx, tailX, half, tailY - capH, tailX, half, tailY + capH * 0.4);
      }
      ctx.globalAlpha = stageAlpha * capFade;
      ctx.fillStyle = isMissed ? MISSED_PALETTE.tailCap : LANE_PALETTE[lane].tailCap;
      ctx.fill();
      if (isString) {
        // The same nickel collar as the note's, closing the string off.
        ctx.strokeStyle = NICKEL;
        ctx.lineWidth = Math.max(1, 2.6 * tailScale * u);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }
}
