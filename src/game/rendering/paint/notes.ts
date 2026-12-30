/** Draws the chart's notes: sustain ribbons, then chord bars, then gems on top. */
import type { LaneCount } from '../../types';
import type { HighwayGeometry } from '../geometry';
import type { StemRenderIndex } from '../sceneBuilder';
import type { AnyCanvasCtx } from './canvas';
import { drawChordBars } from './chordBars';
import { HoldRibbons } from './holdRibbons';
import type { NoteFrame } from './noteFrame';
import { NotePucks } from './notePucks';
import { ActiveHolds } from './sustains';

export interface NoteDrawRequest {
  stem: StemRenderIndex;
  statuses: Uint8Array;
  dropped: Uint8Array;
  songTime: number;
  lookahead: number;
  laneCount: LaneCount;
  nativeLaneCount: LaneCount;
  duckVisual: number;
  stageAlpha: number;
  isTitle: boolean;
}

export class NoteLayer {
  /** Sustains being held, as of the last `draw`. */
  readonly holds = new ActiveHolds();
  private ribbons = new HoldRibbons();
  private pucks = new NotePucks();

  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    this.ribbons.buildGradients(ctx, g);
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, request: NoteDrawRequest): void {
    this.holds.mask = 0;
    if (request.stem.count === 0) return;

    const { songTime, lookahead } = request;
    const halfSpanSec = (0.040 / g.perspectiveRatio) * lookahead;
    // Listed field by field on purpose: an object spread here doubled the
    // painter's per-frame script time in a minified build.
    const frame: NoteFrame = {
      stem: request.stem,
      statuses: request.statuses,
      dropped: request.dropped,
      songTime,
      lookahead,
      laneCount: request.laneCount,
      nativeLaneCount: request.nativeLaneCount,
      stageAlpha: request.stageAlpha,
      isTitle: request.isTitle,
      dimFactor: 1 - request.duckVisual * 0.42,
      halfSpanSec,
      minSearchTime: songTime - lookahead * 1.15 - halfSpanSec,
      maxSearchTime: songTime + lookahead * 1.05 + halfSpanSec,
    };

    this.ribbons.draw(ctx, g, frame, this.holds);
    drawChordBars(ctx, g, frame);
    this.pucks.draw(ctx, g, frame);
  }
}
