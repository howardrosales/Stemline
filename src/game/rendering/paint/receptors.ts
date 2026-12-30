/** The strike zone: judgment line, one receptor per lane and the key labels. */
import { LANE_KEYS_4, LANE_KEYS_5 } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { laneRgba, whiteRgba } from '../palette';
import { AnyCanvasCtx, strokeSegment, trapezoidQuadPath } from './canvas';
import type { LaneEffects } from './effects';

export function drawJudgmentLine(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  laneCount: number,
  pressedMask: number,
  duckVisual: number,
  effects: LaneEffects
): void {
  const u = g.unitScale;
  // Bone-white horizontal judgment line across all lanes
  strokeSegment(
    ctx,
    g.centerX - g.judgeHalfW,
    g.judgeY,
    g.centerX + g.judgeHalfW,
    g.judgeY,
    whiteRgba(0.88 - duckVisual * 0.45),
    Math.max(1.5, 2.5 * u)
  );

  const backY = g.receptorBackY;
  const frontY = g.receptorFrontY;
  const backHalfW = layout.receptorBackHalfW;
  const frontHalfW = layout.receptorFrontHalfW;
  const midHalf = layout.receptorMidHalf;
  const receptorStrokeBase = 0.78 * (1 - duckVisual * 0.5);
  const rimBackPad = 2.5 * u;
  const rimFrontPad = 3 * u;
  const rimYPad = 2 * u;

  for (let i = 0; i < laneCount; i++) {
    const backCx = layout.receptorBackCx[i];
    const frontCx = layout.receptorFrontCx[i];
    const pressed = (pressedMask & (1 << i)) !== 0;
    const glow = effects.laneGlow[i];
    const pop = effects.receptorPop[i];
    const popExpand = pop * 2.8 * u;
    const pressDrop = (pressed ? 2.2 : -pop * 1.6) * u;

    // Outer recessed rim
    trapezoidQuadPath(
      ctx,
      backCx - backHalfW - rimBackPad - popExpand,
      backCx + backHalfW + rimBackPad + popExpand,
      backY - rimYPad + pressDrop,
      frontCx - frontHalfW - rimFrontPad - popExpand,
      frontCx + frontHalfW + rimFrontPad + popExpand,
      frontY + rimYPad + pressDrop
    );
    ctx.fillStyle = '#07090C';
    ctx.fill();

    // Inner receptor housing
    trapezoidQuadPath(
      ctx,
      backCx - backHalfW - popExpand * 0.7,
      backCx + backHalfW + popExpand * 0.7,
      backY + pressDrop,
      frontCx - frontHalfW - popExpand * 0.7,
      frontCx + frontHalfW + popExpand * 0.7,
      frontY + pressDrop
    );
    if (pressed || glow > 0.08) {
      ctx.fillStyle = laneRgba(i, pressed ? 0.90 : Math.max(0.20, glow * 0.72));
    } else {
      ctx.fillStyle = '#191E27';
    }
    ctx.fill();

    ctx.strokeStyle = pressed ? '#F4F2ED' : laneRgba(i, receptorStrokeBase);
    ctx.lineWidth = Math.max(1.1, (pressed ? 2.2 : 1.7) * u);
    ctx.stroke();

    // Center strike bar
    const midY = g.receptorMidY + pressDrop;
    const midCx = (backCx + frontCx) * 0.5;
    strokeSegment(
      ctx,
      midCx - midHalf,
      midY,
      midCx + midHalf,
      midY,
      pressed ? 'rgba(11,13,16,0.58)' : 'rgba(244,242,237,0.22)',
      Math.max(1.0, 1.6 * u)
    );
  }
}

export function drawKeyLabels(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  laneCount: number,
  pressedMask: number
): void {
  const keys = laneCount === 4 ? LANE_KEYS_4 : LANE_KEYS_5;
  ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cy = g.judgeY + 34;

  for (let i = 0; i < laneCount; i++) {
    ctx.fillStyle = (pressedMask & (1 << i)) !== 0 ? '#F4F2ED' : 'rgba(244, 242, 237, 0.45)';
    ctx.fillText(keys[i], layout.judgeCenters[i], cy);
  }
}
