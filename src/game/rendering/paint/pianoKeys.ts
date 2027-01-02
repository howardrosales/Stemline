/**
 * The keyboard along both edges of the piano highway.
 *
 * The keys are part of the instrument, so they stay put: keys this narrow would
 * strobe if they travelled at road speed. They are painted once into the cached
 * deck. What moves is the music, as a lit key under each beat (see kerbs.ts).
 *
 * Keys are equal lengths of road, so they foreshorten with it. Their positions
 * are counted in "reach": 0 at the judgment line, 1 at the horizon, the same
 * scale a note's time to the line is projected on.
 */
import { projectTimeToDepth } from '../../engine';
import type { HighwayGeometry } from '../geometry';
import type { AnyCanvasCtx } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, depthY, horizonFade } from './edge';

/** Reach of one white key: about 13px at the line on a desktop screen. */
export const KEY_REACH = 0.0048;
/** The white keys run from here to here, in road half widths. */
export const KEY_IN = KERB_IN + 0.005;
export const KEY_OUT = 1.064;
/** Black keys start at the far end of the white ones and stop here. */
export const BLACK_IN = 1.0;
/** Keys shorter than this on screen cannot be told apart. */
const MIN_KEY_PX = 1.7;
/** Single keys fade in over this stretch, as a share of the depth they start at. */
const DETAIL_FADE = 0.5;
/** White keys after which a black key sits, counting from C. */
const HAS_BLACK_KEY = [true, true, false, true, true, true, false];

const SIDES = [-1, 1] as const;

/** Road depth of a point of reach. */
export function depthOfReach(g: HighwayGeometry, reach: number): number {
  return projectTimeToDepth(reach, 0, 1, g.perspectiveRatio);
}

/** Reach of a road depth: the inverse of `depthOfReach`. */
export function reachOfDepth(g: HighwayGeometry, depth: number): number {
  return (1 - depth) / (1 + (g.perspectiveRatio - 1) * depth);
}

/** The nearest the horizon a single key is still wide enough to be drawn. */
export function keyDetailDepth(g: HighwayGeometry): number {
  const q = g.perspectiveRatio;
  return Math.max(0, (Math.sqrt((MIN_KEY_PX * q) / (g.depthSpan * KEY_REACH)) - 1) / (q - 1));
}

/** Adds the same stretch of both edges to the current path. */
export function addBothSides(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  f0: number,
  f1: number,
  farDepth: number,
  nearDepth: number
): void {
  for (const side of SIDES) {
    addStrip(ctx, g, Math.min(side * f0, side * f1), Math.max(side * f0, side * f1), farDepth, nearDepth);
  }
}

export function paintPianoKeys(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  const detail = keyDetailDepth(g);
  const full = Math.min(1, detail * (1 + DETAIL_FADE));
  const first = Math.floor(reachOfDepth(g, g.bottomDepth) / KEY_REACH);
  const last = Math.floor(reachOfDepth(g, detail) / KEY_REACH);

  const lengthwise = (f0: number, f1: number, rgb: string, alpha: number) => {
    ctx.beginPath();
    addBothSides(ctx, g, f0, f1, 0, g.bottomDepth);
    ctx.fillStyle = horizonFade(ctx, g, rgb, alpha);
    ctx.fill();
  };

  /** A colour that changes over from `far` to `near` alpha where single keys appear. */
  const across = (rgb: string, far: number, near: number): CanvasGradient => {
    const grad = ctx.createLinearGradient(0, depthY(g, detail), 0, depthY(g, full));
    grad.addColorStop(0, `rgba(${rgb},${far})`);
    grad.addColorStop(1, `rgba(${rgb},${near})`);
    return grad;
  };
  /** Further off, the keys become one tone each, as dark as they average up close. */
  const blur = (f0: number, f1: number, alpha: number) => {
    ctx.beginPath();
    addBothSides(ctx, g, f0, f1, 0, full);
    ctx.fillStyle = across('12,16,26', alpha, 0);
    ctx.fill();
  };

  /** One batched fill of a short piece of edge at every key boundary that wants one. */
  const atBoundaries = (
    f0: number,
    f1: number,
    from: number,
    to: number,
    rgb: string,
    alpha: number,
    blackOnly: boolean
  ) => {
    ctx.beginPath();
    for (let k = first; k <= last; k++) {
      if (blackOnly && !HAS_BLACK_KEY[((k % 7) + 7) % 7]) continue;
      const far = depthOfReach(g, (k + to) * KEY_REACH);
      const near = Math.min(g.bottomDepth, depthOfReach(g, (k + from) * KEY_REACH));
      if (near > far) addBothSides(ctx, g, f0, f1, far, near);
    }
    ctx.fillStyle = across(rgb, 0, alpha);
    ctx.fill();
  };

  // The case the keys sit in.
  lengthwise(KERB_IN, KERB_OUT, '6,8,13', 1);

  // Ivory, a little shaded towards the far end of each key.
  lengthwise(KEY_IN, KEY_OUT, '205,204,196', 1);
  lengthwise(BLACK_IN, KEY_OUT, '20,26,38', 0.18);
  blur(KEY_IN, BLACK_IN, 0.2);
  blur(BLACK_IN, KEY_OUT, 0.6);
  atBoundaries(KEY_IN, KEY_OUT, -0.07, 0.07, '18,22,32', 0.85, false);

  // Black keys: their shadow on the ivory, the key, and the light on its tip.
  atBoundaries(BLACK_IN - 0.007, KEY_OUT, -0.4, 0.2, '8,10,16', 0.35, true);
  atBoundaries(BLACK_IN, KEY_OUT, -0.29, 0.29, '11,13,19', 1, true);
  atBoundaries(BLACK_IN + 0.005, BLACK_IN + 0.014, -0.18, 0.18, '130,148,172', 0.75, true);

  // The felt strip behind the keys, then the lacquered rim with its one highlight.
  lengthwise(KEY_OUT, KEY_OUT + 0.007, '122,36,52', 1);
  lengthwise(KEY_OUT + 0.014, KEY_OUT + 0.017, '232,242,255', 0.22);
}
