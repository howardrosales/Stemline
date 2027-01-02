/** Draws the chart's notes: sustain ribbons, then gems on top. */
import type { StemId } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import type { StemRenderIndex } from '../sceneBuilder';
import type { AbsorbPool } from './absorb';
import type { AnyCanvasCtx } from './canvas';
import { HoldRibbons } from './holdRibbons';
import type { NoteFrame } from './noteFrame';
import { NotePucks } from './notePucks';
import { drawReceptorRims } from './receptors';
import { ActiveHolds } from './sustains';

export interface NoteDrawRequest {
  /** Which instrument's notes these are. */
  part: StemId;
  layout: LaneLayoutCache;
  pressedMask: number;
  stem: StemRenderIndex;
  statuses: Uint8Array;
  dropped: Uint8Array;
  songTime: number;
  lookahead: number;
  duckVisual: number;
  stageAlpha: number;
  isTitle: boolean;
}

export class NoteLayer {
  /** Sustains being held, as of the last `draw`. */
  readonly holds = new ActiveHolds();
  private ribbons = new HoldRibbons();
  private pucks = new NotePucks();
  private frame: NoteFrame | null = null;

  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    this.ribbons.buildGradients(ctx, g);
  }

  /**
   * Struck gems on their way into the pads. Call after `draw` and after the hit
   * flashes, which would otherwise wash the gem out. `motion` false = fade only.
   */
  drawStruck(ctx: AnyCanvasCtx, g: HighwayGeometry, absorbing: AbsorbPool, motion: boolean): void {
    if (this.frame && !this.frame.isTitle) {
      this.pucks.drawAbsorbing(ctx, g, this.frame, absorbing, motion);
    }
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, request: NoteDrawRequest): void {
    this.holds.mask = 0;
    this.frame = null;
    if (request.stem.count === 0) return;

    const { songTime, lookahead } = request;
    const halfSpanSec = (0.040 / g.perspectiveRatio) * lookahead;
    // Listed field by field on purpose: an object spread here doubled the
    // painter's per-frame script time in a minified build.
    const frame: NoteFrame = {
      part: request.part,
      stem: request.stem,
      statuses: request.statuses,
      dropped: request.dropped,
      songTime,
      lookahead,
      stageAlpha: request.stageAlpha,
      isTitle: request.isTitle,
      dimFactor: 1 - request.duckVisual * 0.42,
      halfSpanSec,
      minSearchTime: songTime - lookahead * 1.15 - halfSpanSec,
      maxSearchTime: songTime + lookahead * 1.05 + halfSpanSec,
    };

    this.ribbons.draw(ctx, g, frame, this.holds);
    // Between the two passes: over the ribbons, under the gems.
    drawReceptorRims(ctx, g, request.layout, request.part, this.ribbons.overPads, request.pressedMask);
    this.pucks.draw(ctx, g, frame);
    this.frame = frame;
  }
}
