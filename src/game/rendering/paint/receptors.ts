/** The strike zone: judgment line, one receptor per lane and the key labels. */
import { LANE_COUNT, LANE_KEYS_4, StemId } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { LANE_PALETTE, darkRgba, laneRgba, whiteRgba } from '../palette';
import { AnyCanvasCtx, strokeSegment } from './canvas';
import { KERB_IN } from './edge';
import type { LaneEffects } from './effects';
import { drawPadCore, drawPadHalo } from './padLight';
import {
  drawDrumBody,
  drawReceptorFace,
  drumPadDrop,
  emptyReceptorShape,
  guitarFerrule,
  receptorPath,
  setReceptorShape,
} from './receptorFace';
import { DRUM_CHROME } from './drumShape';
import { drawBridge, drawFerrule, drawFerruleRing } from './guitarBridge';

/** The unlit pad: gunmetal, matte, black lacquer. The guitar draws its own. */
const RECEPTOR_BASE: Record<Exclude<StemId, 'guitar'>, string> = {
  drums: '#1C1A1D',
  bass: '#16152B',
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
  if (part === 'guitar') {
    drawGuitarStrikeZone(ctx, g, layout, pressedMask, duckVisual, effects);
    return;
  }
  // Bone-white horizontal judgment line across all lanes. On the drum highway
  // it is a fine line that the four drums sit on.
  const isDrums = part === 'drums';
  const isPiano = part === 'piano';
  // The piano's line stops at the keyboard, so the keys run past it unbroken.
  const lineHalfW = g.judgeHalfW * (isPiano ? KERB_IN : 1);
  if (isPiano) {
    strokeSegment(
      ctx,
      g.centerX - lineHalfW,
      g.judgeY + 2.5 * u,
      g.centerX + lineHalfW,
      g.judgeY + 2.5 * u,
      'rgba(0,0,0,0.6)',
      Math.max(1.5, 3 * u)
    );
  }
  strokeSegment(
    ctx,
    g.centerX - lineHalfW,
    g.judgeY,
    g.centerX + lineHalfW,
    g.judgeY,
    whiteRgba(isDrums ? 0.55 - duckVisual * 0.3 : 0.88 - duckVisual * 0.45),
    Math.max(1.5, (isDrums ? 2 : 2.5) * u)
  );

  const midHalf = layout.receptorMidHalf;
  // Drum pads stand free on the road, so their rims carry more light.
  const receptorStrokeBase = (isDrums ? 0.95 : 0.78) * (1 - duckVisual * 0.5);
  const shape = emptyReceptorShape();

  for (let i = 0; i < LANE_COUNT; i++) {
    const pressed = (pressedMask & (1 << i)) !== 0;
    const glow = effects.laneGlow[i];
    const pop = effects.receptorPop[i];

    // Outer recessed rim
    setReceptorShape(shape, g, layout, i, pressed, pop, 1);
    if (isDrums) {
      drawDrumBody(ctx, shape, pressed ? 2.2 * u : 0, u);
    } else {
      receptorPath(ctx, part, shape);
      ctx.fillStyle = '#07090C';
      ctx.fill();
    }

    // Inner receptor housing
    setReceptorShape(shape, g, layout, i, pressed, pop);
    receptorPath(ctx, part, shape);
    if (pressed || glow > 0.08) {
      ctx.fillStyle = laneRgba(i, pressed ? 0.90 : Math.max(0.20, glow * 0.72));
    } else {
      ctx.fillStyle = RECEPTOR_BASE[part];
    }
    ctx.fill();

    // A pale tint of the lane, not stark white: a note lands inside this rim.
    ctx.strokeStyle = pressed ? LANE_PALETTE[i].tailCap : laneRgba(i, receptorStrokeBase);
    // The drum's wider chrome hoop needs a bolder band of lane colour beside it.
    ctx.lineWidth = isDrums
      ? Math.max(2.4, (pressed ? 4 : 4.6) * u)
      : Math.max(1.1, (pressed ? 2.2 : 1.7) * u);
    ctx.stroke();

    drawReceptorFace(ctx, part, shape, midHalf, pressed, u, laneRgba(i, receptorStrokeBase * 0.85));

    // A press or a fresh hit lights the pad in its own outline.
    if (pressed || glow > 0.08) {
      drawPadHalo(ctx, part, shape, i, pressed ? Math.max(0.7, glow) : glow, u);
      if (pressed) drawPadCore(ctx, part, shape, i, 0.22);
    }
  }
}

/** The guitar's bridge and its four ferrules (guitarBridge.ts). */
function drawGuitarStrikeZone(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  pressedMask: number,
  duckVisual: number,
  effects: LaneEffects
): void {
  const u = g.unitScale;
  const shape = emptyReceptorShape();
  drawBridge(ctx, g, duckVisual);
  for (let i = 0; i < LANE_COUNT; i++) {
    const pressed = (pressedMask & (1 << i)) !== 0;
    const glow = effects.laneGlow[i];
    setReceptorShape(shape, g, layout, i, pressed, effects.receptorPop[i]);
    drawFerrule(ctx, g, guitarFerrule(shape), i, pressed, glow, duckVisual);
    if (pressed || glow > 0.08) {
      drawPadHalo(ctx, 'guitar', shape, i, pressed ? Math.max(0.7, glow) : glow, u);
    }
  }
}

const rimShape = emptyReceptorShape();

/**
 * Redraws the rim of each pad a sustain is sliding over, so the strike zone
 * stays readable. Called before the gems, which always stay on top.
 */
export function drawReceptorRims(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  part: StemId,
  laneMask: number,
  pressedMask: number
): void {
  if (laneMask === 0) return;
  const u = g.unitScale;
  for (let i = 0; i < LANE_COUNT; i++) {
    if ((laneMask & (1 << i)) === 0) continue;
    const pressed = (pressedMask & (1 << i)) !== 0;
    if (part === 'guitar') {
      const shape = setReceptorShape(rimShape, g, layout, i, pressed, 0);
      drawFerruleRing(ctx, guitarFerrule(shape), i, pressed, u);
      continue;
    }
    receptorPath(ctx, part, setReceptorShape(rimShape, g, layout, i, pressed, 0));
    // A drum keeps its chrome hoop; a dark band here would paint it out.
    if (part !== 'drums') {
      ctx.strokeStyle = darkRgba(0.85);
      ctx.lineWidth = Math.max(3, 5 * u);
      ctx.stroke();
    } else {
      receptorPath(ctx, part, setReceptorShape(rimShape, g, layout, i, pressed, 0, 1));
      ctx.strokeStyle = DRUM_CHROME;
      ctx.lineWidth = Math.max(1.6, 2.6 * u);
      ctx.stroke();
      receptorPath(ctx, part, setReceptorShape(rimShape, g, layout, i, pressed, 0));
    }
    ctx.strokeStyle = pressed ? LANE_PALETTE[i].tailCap : laneRgba(i, 1);
    ctx.lineWidth = Math.max(1.2, 2 * u);
    ctx.stroke();
  }
}

export function drawKeyLabels(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  part: StemId,
  pressedMask: number
): void {
  ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // A drum's shell reaches lower than the flat pads, so its keycaps move down.
  const below =
    part === 'drums'
      ? drumPadDrop(setReceptorShape(rimShape, g, layout, 0, false, 0, 1)) + 15
      : part === 'guitar'
        ? 50 * Math.max(0.8, g.unitScale)
        : 34;
  const cy = g.judgeY + Math.max(34, below);

  for (let i = 0; i < LANE_COUNT; i++) {
    const pressed = (pressedMask & (1 << i)) !== 0;
    const x = layout.judgeCenters[i];
    // A keycap behind the letter, so a passing sustain never swallows it.
    ctx.fillStyle = darkRgba(0.82);
    ctx.fillRect(x - 10, cy - 9, 20, 17);
    ctx.fillStyle = laneRgba(i, pressed ? 1 : 0.55);
    ctx.fillRect(x - 10, cy + 8, 20, 2);
    ctx.fillStyle = pressed ? '#F4F2ED' : 'rgba(244, 242, 237, 0.62)';
    ctx.fillText(LANE_KEYS_4[i], x, cy);
  }
}
