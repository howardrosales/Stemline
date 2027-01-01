/** The strike zone: judgment line, one receptor per lane and the key labels. */
import { LANE_COUNT, LANE_KEYS_4, StemId } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { laneRgba, whiteRgba } from '../palette';
import { AnyCanvasCtx, strokeSegment } from './canvas';
import type { LaneEffects } from './effects';
import { ReceptorShape, drawReceptorFace, receptorPath } from './receptorFace';

/** The unlit pad: gunmetal, matte, dark wood, black lacquer. */
const RECEPTOR_BASE: Record<StemId, string> = {
  drums: '#252A31',
  bass: '#16152B',
  guitar: '#2D1C10',
  piano: '#10151F',
};

export function drawJudgmentLine(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  part: StemId,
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
  const shape: ReceptorShape = { backCx: 0, frontCx: 0, backHalfW: 0, frontHalfW: 0, backY: 0, frontY: 0 };

  for (let i = 0; i < LANE_COUNT; i++) {
    const backCx = layout.receptorBackCx[i];
    const frontCx = layout.receptorFrontCx[i];
    const pressed = (pressedMask & (1 << i)) !== 0;
    const glow = effects.laneGlow[i];
    const pop = effects.receptorPop[i];
    const popExpand = pop * 2.8 * u;
    const pressDrop = (pressed ? 2.2 : -pop * 1.6) * u;

    // Outer recessed rim
    shape.backCx = backCx;
    shape.frontCx = frontCx;
    shape.backHalfW = backHalfW + rimBackPad + popExpand;
    shape.frontHalfW = frontHalfW + rimFrontPad + popExpand;
    shape.backY = backY - rimYPad + pressDrop;
    shape.frontY = frontY + rimYPad + pressDrop;
    receptorPath(ctx, part, shape);
    ctx.fillStyle = '#07090C';
    ctx.fill();

    // Inner receptor housing
    shape.backHalfW = backHalfW + popExpand * 0.7;
    shape.frontHalfW = frontHalfW + popExpand * 0.7;
    shape.backY = backY + pressDrop;
    shape.frontY = frontY + pressDrop;
    receptorPath(ctx, part, shape);
    if (pressed || glow > 0.08) {
      ctx.fillStyle = laneRgba(i, pressed ? 0.90 : Math.max(0.20, glow * 0.72));
    } else {
      ctx.fillStyle = RECEPTOR_BASE[part];
    }
    ctx.fill();

    ctx.strokeStyle = pressed ? '#F4F2ED' : laneRgba(i, receptorStrokeBase);
    ctx.lineWidth = Math.max(1.1, (pressed ? 2.2 : 1.7) * u);
    ctx.stroke();

    drawReceptorFace(ctx, part, shape, midHalf, pressed, u, laneRgba(i, receptorStrokeBase * 0.85));
  }
}

export function drawKeyLabels(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  pressedMask: number
): void {
  ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cy = g.judgeY + 34;

  for (let i = 0; i < LANE_COUNT; i++) {
    ctx.fillStyle = (pressedMask & (1 << i)) !== 0 ? '#F4F2ED' : 'rgba(244, 242, 237, 0.45)';
    ctx.fillText(LANE_KEYS_4[i], layout.judgeCenters[i], cy);
  }
}
