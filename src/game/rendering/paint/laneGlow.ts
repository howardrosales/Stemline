/** Pre-baked soft columns that light a lane when it is pressed or hit. */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { laneRgba } from '../palette';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx, trapezoidQuadPath } from './canvas';

interface LaneGlowLayer {
  canvas: AnyCanvas;
  x: number;
  y: number;
  w: number;
  h: number;
}

export class LaneGlowOverlays {
  private layers: LaneGlowLayer[] = [];
  private stale = true;

  constructor(private createSurface: SurfaceFactory) {}

  markStale(): void {
    this.stale = true;
  }

  dispose(): void {
    this.layers = [];
  }

  ensure(g: HighwayGeometry, layout: LaneLayoutCache): void {
    if (!this.stale && this.layers.length === LANE_COUNT) return;
    this.stale = false;
    this.layers = [];

    const glowTopY = g.topY;
    const glowBotY = g.bottomY;
    const boxH = Math.max(1, Math.ceil(glowBotY - glowTopY));
    const judgeStop = Math.min(0.95, Math.max(0.4, (g.judgeY + 30 - glowTopY) / boxH));

    for (let i = 0; i < LANE_COUNT; i++) {
      const topL = layout.topEdges[i];
      const topR = layout.topEdges[i + 1];
      const botL = layout.botEdges[i];
      const botR = layout.botEdges[i + 1];

      const minX = Math.floor(Math.min(topL, botL));
      const maxX = Math.ceil(Math.max(topR, botR));
      const boxW = Math.max(1, maxX - minX);

      // Smooth vertical gradients look identical at 1x logical pixels and cut mobile GPU fill 4x on DPR>=2.
      const surface = this.createSurface(boxW, boxH);
      const ctx = get2dCtx(surface, true);
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, -minX, -glowTopY);
        trapezoidQuadPath(ctx, topL, topR, g.topY, botL, botR, g.bottomY);
        const column = ctx.createLinearGradient(0, glowTopY, 0, glowBotY);
        column.addColorStop(0, 'rgba(0,0,0,0)');
        column.addColorStop(judgeStop * 0.55, laneRgba(i, 0.35));
        column.addColorStop(judgeStop, laneRgba(i, 1.0));
        // Eases off past the pad, so the pad's own shape stays the brightest thing.
        column.addColorStop(1, laneRgba(i, 0.3));
        ctx.fillStyle = column;
        ctx.fill();
      }
      this.layers.push({ canvas: surface, x: minX, y: glowTopY, w: boxW, h: boxH });
    }
  }

  draw(ctx: AnyCanvasCtx, pressedMask: number, laneGlow: Float32Array): void {
    for (let i = 0; i < LANE_COUNT; i++) {
      const pressed = (pressedMask & (1 << i)) !== 0;
      const glow = laneGlow[i];
      if (!pressed && !(glow > 0.015)) continue;
      const layer = this.layers[i];
      if (!layer) continue;
      ctx.globalAlpha = pressed ? Math.max(0.19, glow * 0.27) : glow * 0.24;
      ctx.drawImage(layer.canvas, layer.x, layer.y, layer.w, layer.h);
    }
    ctx.globalAlpha = 1;
  }
}
