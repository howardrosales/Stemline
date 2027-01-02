/**
 * Both edges of the piano highway: the rim of a grand piano's case.
 *
 * From the lanes outward: the thin wine-red felt that sits behind a piano's
 * keys, an ivory binding, then polished black lacquer with one long reflection.
 * No keys are drawn; the material alone says "piano".
 *
 * Everything runs along the road, so it is painted once into the cached deck.
 * What moves with the music is a glint on the lacquer (see kerbs.ts).
 */
import type { HighwayGeometry } from '../geometry';
import type { AnyCanvasCtx } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, horizonFade } from './edge';

/** [from, to, colour, alpha], across in road half widths. Painted in order. */
export type RimLayer = readonly [number, number, string, number];

export const RIM_LAYERS: readonly RimLayer[] = [
  // The lacquer body, over the whole kerb.
  [KERB_IN, KERB_OUT, '6,8,13', 1],
  // Felt and binding.
  [0.956, 0.966, '112,32,48', 0.9],
  [0.969, 0.9735, '226,218,198', 0.5],
  // The rounded top of the rim: a broad sheen tightening to one bright line.
  [0.99, 1.062, '120,154,200', 0.07],
  [1.002, 1.044, '150,184,228', 0.09],
  [1.012, 1.028, '188,214,246', 0.14],
  [1.017, 1.022, '236,244,255', 0.42],
  // Light catching the outer shoulder.
  [1.07, 1.076, '170,196,232', 0.2],
];

/** Adds the same stretch of both edges to the current path. */
export function addBothSides(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  f0: number,
  f1: number,
  farDepth: number,
  nearDepth: number
): void {
  addStrip(ctx, g, f0, f1, farDepth, nearDepth);
  addStrip(ctx, g, -f1, -f0, farDepth, nearDepth);
}

export function paintPianoRim(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  for (const [f0, f1, rgb, alpha] of RIM_LAYERS) {
    ctx.beginPath();
    addBothSides(ctx, g, f0, f1, 0, g.bottomDepth);
    ctx.fillStyle = horizonFade(ctx, g, rgb, alpha);
    ctx.fill();
  }
}
