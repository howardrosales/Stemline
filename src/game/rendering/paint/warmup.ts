/** One-off, off-screen draws so the first hit or miss never stalls mid-song. */
import { laneRgba, stageDimRgba } from '../palette';
import type { AnyCanvasCtx } from './canvas';

/** Pre-warms font shaping (timing cue and key labels) and GPU draw paths. */
export function warmCanvas(ctx: AnyCanvasCtx, duckedRail: CanvasGradient | null): void {
  const prevAlpha = ctx.globalAlpha;
  try {
    ctx.globalAlpha = 0.01;
    // Warm IBM Plex Mono font rasterization & glyph atlas in worker
    ctx.font = '600 10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillStyle = '#E87A6A';
    ctx.fillText('LATE', -64, -64);
    ctx.fillStyle = '#7BA7FF';
    ctx.fillText('EARLY', -64, -64);
    ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
    ctx.fillText('DFJKS', -64, -64);

    // Warm ducked rail gradient & stroke path
    if (duckedRail) {
      ctx.beginPath();
      ctx.moveTo(-10, -10);
      ctx.lineTo(-2, -2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = duckedRail;
      ctx.stroke();
    }
    // Warm stage dim fill & particle rect blend state
    ctx.fillStyle = stageDimRgba(0.05);
    ctx.fillRect(-10, -10, 2, 2);
    ctx.fillStyle = laneRgba(0, 0.5);
    ctx.fillRect(-10, -10, 2, 2);
  } finally {
    ctx.globalAlpha = prevAlpha;
  }
}
