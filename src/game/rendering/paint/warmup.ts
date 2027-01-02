/** One-off, invisible draws so the first hit or miss never stalls mid-song. */
import { laneRgba, stageDimRgba } from '../palette';
import { CUE_STYLE, cueFont } from './effects';
import type { AnyCanvasCtx } from './canvas';

/** Pre-warms font shaping (timing cue and key labels) and GPU draw paths. */
export function warmCanvas(ctx: AnyCanvasCtx, duckedRail: CanvasGradient | null): void {
  const prevAlpha = ctx.globalAlpha;
  try {
    ctx.globalAlpha = 0.01;
    // The judgement call-outs exactly as effects.ts draws them, outline included.
    // Drawn on the canvas: off it, the browser may skip the work. The next frame
    // paints over them.
    ctx.lineWidth = 3;
    for (const style of Object.values(CUE_STYLE)) {
      ctx.font = cueFont(style.size);
      ctx.strokeStyle = 'rgba(7, 9, 12, 0.85)';
      ctx.strokeText(style.label, 8, 24);
      ctx.fillStyle = style.color;
      ctx.fillText(style.label, 8, 24);
    }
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
