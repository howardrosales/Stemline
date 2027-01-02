/**
 * The receptor pads, one build per instrument. All four sit on the same spot,
 * so the touch zone and the strike position are identical. The drum pad is the
 * ellipse that sits in that footprint.
 *
 *   drums   a round drum: head, chrome hoop and lugged shell
 *   bass    a thick rounded pad
 *   guitar  a nickel ferrule on the bridge, for the fret button that lands in it
 *   piano   a rounded lacquer key with an ivory lip
 */
import type { StemId } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { bassPadPath } from './bassShape';
import { GEM_TILT, gemPath } from './guitarShape';
import { pianoKeyPath } from './pianoShape';
import type { AnyCanvasCtx } from './canvas';
import {
  DRUM_CHROME,
  DRUM_CHROME_LIGHT,
  DRUM_SHELL,
  DRUM_WALL,
  PAD_RY_PER_DEPTH,
  drumHeadPath,
  drumWallPath,
} from './drumShape';

export interface ReceptorShape {
  backCx: number;
  frontCx: number;
  backHalfW: number;
  frontHalfW: number;
  backY: number;
  frontY: number;
}

/**
 * Where a lane's pad sits right now. The resting pad, the held pad, the ripple
 * and the rim over a passing sustain all start from this, so they never drift
 * apart. `margin` is how far outside the housing the outline runs (the outer
 * rim is 1), in the same units for every part.
 */
export function setReceptorShape(
  out: ReceptorShape,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  lane: number,
  pressed: boolean,
  pop: number,
  margin = 0
): ReceptorShape {
  const u = g.unitScale;
  const popExpand = pop * 2.8 * u * (margin > 0 ? 1 : 0.7);
  const drop = (pressed ? 2.2 : -pop * 1.6) * u;
  out.backCx = layout.receptorBackCx[lane];
  out.frontCx = layout.receptorFrontCx[lane];
  out.backHalfW = layout.receptorBackHalfW + popExpand + 2.5 * u * margin;
  out.frontHalfW = layout.receptorFrontHalfW + popExpand + 3 * u * margin;
  out.backY = g.receptorBackY + drop - 2 * u * margin;
  out.frontY = g.receptorFrontY + drop + 2 * u * margin;
  return out;
}

export function emptyReceptorShape(): ReceptorShape {
  return { backCx: 0, frontCx: 0, backHalfW: 0, frontHalfW: 0, backY: 0, frontY: 0 };
}

/** The ellipse a drum pad fills within its footprint. */
export function drumPadEllipse(s: ReceptorShape) {
  return {
    cx: (s.backCx + s.frontCx) / 2,
    cy: (s.backY + s.frontY) / 2,
    rx: (s.backHalfW + s.frontHalfW) / 2,
    ry: Math.max(1, (s.frontY - s.backY) * PAD_RY_PER_DEPTH),
  };
}

/** How far a drum pad reaches below its centre, shell included. */
export function drumPadDrop(s: ReceptorShape): number {
  const { rx, ry } = drumPadEllipse(s);
  return ry + rx * DRUM_WALL;
}

/**
 * The drum under the head, drawn before the pad itself. `s` is the outer rim
 * (margin 1). `sink` is how far a held pad has gone down into its shell.
 */
export function drawDrumBody(ctx: AnyCanvasCtx, s: ReceptorShape, sink: number, u: number): void {
  const { cx, cy, rx, ry } = drumPadEllipse(s);
  const wall = Math.max(1, rx * DRUM_WALL - sink);

  drumHeadPath(ctx, cx, cy + wall * 1.4, rx * 1.07, ry * 1.1);
  ctx.fillStyle = 'rgba(3, 4, 6, 0.6)';
  ctx.fill();

  drumWallPath(ctx, cx, cy, rx, ry, wall);
  ctx.fillStyle = DRUM_SHELL;
  ctx.fill();
  ctx.strokeStyle = '#07090C';
  ctx.lineWidth = Math.max(1, 1.5 * u);
  ctx.stroke();

  // Three tension lugs on the near side of the shell.
  ctx.beginPath();
  for (const at of [-0.62, 0, 0.62]) {
    const x = cx + at * rx;
    const y = cy + ry * Math.sqrt(1 - at * at);
    ctx.moveTo(x, y + wall * 0.18);
    ctx.lineTo(x, y + wall * 0.82);
  }
  ctx.strokeStyle = DRUM_CHROME;
  ctx.lineWidth = Math.max(1.4, 4 * u);
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.lineCap = 'butt';

  // The hoop: the ring left showing around the head.
  drumHeadPath(ctx, cx, cy, rx, ry);
  ctx.fillStyle = DRUM_CHROME;
  ctx.fill();
  ctx.strokeStyle = DRUM_CHROME_LIGHT;
  ctx.lineWidth = Math.max(0.8, 1.2 * u);
  ctx.stroke();
}

/** The guitar's round ferrule within a pad footprint. */
export function guitarFerrule(s: ReceptorShape) {
  return {
    cx: (s.backCx + s.frontCx) / 2,
    cy: (s.backY + s.frontY) / 2,
    // Wider than the button that lands in it (0.305 of a lane), so a rim shows.
    rx: Math.max(1, (s.backHalfW + s.frontHalfW) * 0.49),
  };
}

/** The highest point of a pad's outline: a ferrule and a drum reach past `backY`. */
export function padTop(part: StemId, s: ReceptorShape): number {
  const cy = (s.backY + s.frontY) / 2;
  if (part === 'drums') return cy - drumPadEllipse(s).ry;
  if (part === 'guitar') return cy - guitarFerrule(s).rx * GEM_TILT;
  return s.backY;
}

/** The pad's outline. Drums are round, bass a soft pad, guitar a ring, piano a key. */
export function receptorPath(ctx: AnyCanvasCtx, part: StemId, s: ReceptorShape): void {
  if (part === 'drums') {
    const { cx, cy, rx, ry } = drumPadEllipse(s);
    drumHeadPath(ctx, cx, cy, rx, ry);
    return;
  }
  if (part === 'guitar') {
    const { cx, cy, rx } = guitarFerrule(s);
    gemPath(ctx, cx, cy, rx);
    return;
  }
  if (part !== 'bass') {
    pianoKeyPath(ctx, s.backCx, s.backHalfW, s.backY, s.frontCx, s.frontHalfW, s.frontY);
    return;
  }
  bassPadPath(ctx, s.backCx, s.backHalfW, s.backY, s.frontCx, s.frontHalfW, s.frontY);
}

/** Details over the filled and outlined housing. */
export function drawReceptorFace(
  ctx: AnyCanvasCtx,
  part: StemId,
  s: ReceptorShape,
  midHalf: number,
  pressed: boolean,
  u: number,
  laneTint: string
): void {
  const cx = (s.backCx + s.frontCx) / 2;
  const cy = (s.backY + s.frontY) / 2;
  const depth = s.frontY - s.backY;
  const ink = pressed ? 'rgba(11,13,16,0.6)' : null;
  // A guitar's ferrule is drawn whole (guitarBridge.ts).
  if (part === 'guitar') return;

  if (part === 'drums') {
    // One quiet ring on the head, in the lane's own colour.
    const head = drumPadEllipse(s);
    drumHeadPath(ctx, head.cx, head.cy, head.rx * 0.6, head.ry * 0.56);
    ctx.strokeStyle = ink ?? laneTint;
    ctx.lineWidth = Math.max(1, 2 * u);
    ctx.stroke();
  } else if (part === 'bass') {
    const prevCap = ctx.lineCap;
    ctx.beginPath();
    ctx.moveTo(cx - midHalf, cy);
    ctx.lineTo(cx + midHalf, cy);
    ctx.lineCap = 'round';
    // The wide bar carries the lane's own colour.
    ctx.strokeStyle = ink ?? laneTint;
    ctx.lineWidth = Math.max(2.5, depth * 0.2);
    ctx.stroke();
    ctx.lineCap = prevCap;
  } else {
    // A low shine on the lacquer, and the ivory lip along the front of the key.
    pianoKeyPath(
      ctx,
      s.backCx,
      s.backHalfW * 0.86,
      s.backY + depth * 0.12,
      cx,
      s.frontHalfW * 0.85,
      s.backY + depth * 0.36
    );
    ctx.fillStyle = 'rgba(220,236,255,0.1)';
    ctx.fill();
    pianoKeyPath(
      ctx,
      cx,
      s.frontHalfW * 0.9,
      s.frontY - depth * 0.3,
      s.frontCx,
      s.frontHalfW * 0.91,
      s.frontY - depth * 0.08
    );
    ctx.fillStyle = ink ?? 'rgba(230,226,212,0.9)';
    ctx.fill();
  }
}
