/**
 * The soft columns that light a lane when it is pressed, hit or held.
 *
 * Each one is filled straight onto the road: the lane's own outline with a
 * gradient built once per size, so only the lane's pixels are touched. (Keeping
 * each column as a bitmap meant blending its whole bounding box, mostly empty
 * and for the outer lanes nearly twice the lane's width, on every frame a lane
 * was lit. With a sustain held that is every frame.)
 */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { laneRgba } from '../palette';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';

export class LaneGlowOverlays {
  private columns: CanvasGradient[] = [];
  private geom: HighwayGeometry | null = null;
  private layout: LaneLayoutCache | null = null;

  /** Call after a resize, or when the canvas has lost its contents. */
  markStale(): void {
    this.columns = [];
  }

  dispose(): void {
    this.columns = [];
    this.geom = null;
    this.layout = null;
  }

  ensure(ctx: AnyCanvasCtx, g: HighwayGeometry, layout: LaneLayoutCache): void {
    if (this.columns.length === LANE_COUNT && this.geom === g && this.layout === layout) return;
    this.geom = g;
    this.layout = layout;
    this.columns = [];

    const boxH = Math.max(1, Math.ceil(g.bottomY - g.topY));
    const judgeStop = Math.min(0.95, Math.max(0.4, (g.judgeY + 30 - g.topY) / boxH));

    for (let i = 0; i < LANE_COUNT; i++) {
      const column = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
      column.addColorStop(0, 'rgba(0,0,0,0)');
      column.addColorStop(judgeStop * 0.55, laneRgba(i, 0.35));
      column.addColorStop(judgeStop, laneRgba(i, 1.0));
      // Eases off past the pad, so the pad's own shape stays the brightest thing.
      column.addColorStop(1, laneRgba(i, 0.3));
      this.columns.push(column);
    }
  }

  draw(ctx: AnyCanvasCtx, pressedMask: number, laneGlow: Float32Array): void {
    const g = this.geom;
    const layout = this.layout;
    if (!g || !layout) return;
    for (let i = 0; i < LANE_COUNT; i++) {
      const pressed = (pressedMask & (1 << i)) !== 0;
      const glow = laneGlow[i];
      if (!pressed && !(glow > 0.015)) continue;
      const column = this.columns[i];
      if (!column) continue;
      ctx.globalAlpha = pressed ? Math.max(0.19, glow * 0.27) : glow * 0.24;
      trapezoidQuadPath(
        ctx,
        layout.topEdges[i],
        layout.topEdges[i + 1],
        g.topY,
        layout.botEdges[i],
        layout.botEdges[i + 1],
        g.bottomY
      );
      ctx.fillStyle = column;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}
