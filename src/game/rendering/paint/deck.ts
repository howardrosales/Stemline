/**
 * Paints the static road surface onto its cached layer: the slab, the floor
 * grain of the instrument's material, its lane dividers and the kerb beds.
 * Painted once per part and size, so detail here costs nothing per frame.
 *
 * Floor detail only ever runs along the road. Lines across the lanes would not
 * scroll and could be read as beat lines.
 */
import { LANE_COUNT, StemId } from '../../types';
import type { STEM_THEMES } from '../atmosphere';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, depthY, edgeX, horizonFade } from './edge';
import { paintRoadLight, paintStrikeBed } from './strike';

const SIDES = [-1, 1] as const;

/** A repeatable 0..1 value, so the wood looks the same on every repaint. */
function noise(i: number): number {
  const v = Math.sin(i * 12.9898) * 43758.5453;
  return v - Math.floor(v);
}

/** Fills one lengthwise strip, `f0` to `f1` in half widths from the centre. */
function strip(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  f0: number,
  f1: number,
  rgb: string,
  alpha: number
): void {
  ctx.beginPath();
  addStrip(ctx, g, f0, f1, 0, g.bottomDepth);
  ctx.fillStyle = horizonFade(ctx, g, rgb, alpha);
  ctx.fill();
}

/** Position of divider `i` (0..LANE_COUNT) in half widths. */
const dividerAt = (i: number) => (i / LANE_COUNT) * 2 - 1;

/** Smooth dark stage riser: a soft sheen down each lane and fine warm seams. */
function paintRiser(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  for (let lane = 0; lane < LANE_COUNT; lane++) {
    const mid = dividerAt(lane + 0.5);
    strip(ctx, g, mid - 0.17, mid + 0.17, '255,225,210', 0.012);
    strip(ctx, g, mid - 0.09, mid + 0.09, '255,225,210', 0.014);
  }
  for (let i = 1; i < LANE_COUNT; i++) {
    const at = dividerAt(i);
    strip(ctx, g, at - 0.012, at + 0.012, '0,0,0', 0.5);
    strip(ctx, g, at - 0.003, at + 0.003, '255,205,185', 0.22);
  }
}

/** The drum's hoop: one round chrome bar down each side, lit from above. */
function paintHoop(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  for (const side of SIDES) {
    strip(ctx, g, side * 1.03, side * KERB_OUT, '74,82,94', 1);
    strip(ctx, g, side * 1.038, side * 1.072, '158,168,182', 1);
    strip(ctx, g, side * 1.046, side * 1.058, '238,242,247', 0.95);
    strip(ctx, g, side * 1.022, side * 1.03, '0,0,0', 0.6);
  }
}

/**
 * Half width of each lane's string, lowest (thickest) on the left, in road half
 * widths. Four lanes, four strings.
 */
const STRING_GAUGE = [0.0125, 0.0105, 0.0088, 0.0072] as const;

/**
 * A bass neck under stage light: a dark matte slab with one heavy string down
 * the middle of each lane, running into its pad.
 */
function paintBassStrings(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  for (let lane = 0; lane < LANE_COUNT; lane++) {
    const mid = dividerAt(lane + 0.5);
    const gauge = STRING_GAUGE[lane];
    // A low pool of light under the string, so each lane reads as a soft channel.
    strip(ctx, g, mid - 0.17, mid + 0.17, '139,124,255', 0.022);
    strip(ctx, g, mid - 0.09, mid + 0.09, '139,124,255', 0.026);
    // Shadow, steel, then the light along its upper side.
    strip(ctx, g, mid - gauge * 0.4, mid + gauge * 2, '0,0,0', 0.6);
    strip(ctx, g, mid - gauge, mid + gauge, '126,119,168', 0.43);
    strip(ctx, g, mid - gauge * 0.6, mid - gauge * 0.05, '214,208,255', 0.28);
  }
  for (let i = 1; i < LANE_COUNT; i++) {
    const at = dividerAt(i);
    strip(ctx, g, at - 0.016, at + 0.016, '0,0,0', 0.5);
    strip(ctx, g, at - 0.0035, at + 0.0035, '139,124,255', 0.24);
  }
}

/** Brushed rosewood with strings for lane dividers and a warm tube glow at the sides. */
function paintWood(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  const tones = [
    horizonFade(ctx, g, '214,140,82', 0.13),
    horizonFade(ctx, g, '0,0,0', 0.36),
  ];
  const STEPS = 14;
  for (let n = 0; n < 46; n++) {
    const base = (noise(n) * 2 - 1) * (KERB_IN - 0.03);
    ctx.beginPath();
    for (let s = 0; s <= STEPS; s++) {
      const depth = (s / STEPS) * g.bottomDepth;
      const wave = Math.sin(s * (0.35 + noise(n + 90) * 0.5) + noise(n + 7) * 6) * 0.012;
      const x = edgeX(g, depth, base + wave);
      if (s === 0) ctx.moveTo(x, depthY(g, depth));
      else ctx.lineTo(x, depthY(g, depth));
    }
    ctx.strokeStyle = tones[n % 2];
    ctx.lineWidth = Math.max(0.7, (0.8 + noise(n + 31) * 2.4) * g.unitScale);
    ctx.stroke();
  }
  for (let i = 1; i < LANE_COUNT; i++) {
    const at = dividerAt(i);
    strip(ctx, g, at + 0.002, at + 0.016, '0,0,0', 0.55);
    strip(ctx, g, at - 0.004, at + 0.004, '232,190,118', 0.42);
  }
  for (const side of SIDES) {
    strip(ctx, g, side * (KERB_IN - 0.1), side * KERB_IN, '255,140,40', 0.07);
    strip(ctx, g, side * (KERB_IN - 0.04), side * KERB_IN, '255,165,60', 0.16);
  }
}

/** Polished black lacquer: long reflections and thin glass-bright dividers. */
function paintLacquer(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  const reflections: ReadonlyArray<readonly [number, number, number]> = [
    [-0.9, -0.72, 0.045],
    [-0.7, -0.675, 0.11],
    [-0.36, -0.14, 0.028],
    [0.16, 0.185, 0.09],
    [0.22, 0.42, 0.04],
    [0.77, 0.8, 0.1],
  ];
  for (const [from, to, alpha] of reflections) strip(ctx, g, from, to, '196,224,255', alpha);
  for (let i = 1; i < LANE_COUNT; i++) {
    const at = dividerAt(i);
    strip(ctx, g, at - 0.0035, at + 0.0035, '232,242,255', 0.3);
  }
}

const SURFACES: Record<StemId, (ctx: AnyCanvasCtx, g: HighwayGeometry) => void> = {
  drums: paintRiser,
  bass: paintBassStrings,
  guitar: paintWood,
  piano: paintLacquer,
};

/** What the moving kerb details (kerbs.ts) sit on. */
const KERB_BEDS: Record<StemId, string> = {
  drums: '58,26,21',
  bass: '6,5,13',
  guitar: '74,44,22',
  piano: '168,165,154',
};

export function paintDeck(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  layout: LaneLayoutCache,
  stem: StemId,
  theme: (typeof STEM_THEMES)[StemId]
): void {
  ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

  // 1. Fretboard trapezoid slab, fading in from transparent at the far horizon
  trapezoidQuadPath(
    ctx,
    g.centerX - g.topHalfW,
    g.centerX + g.topHalfW,
    g.topY,
    g.centerX - g.bottomHalfW,
    g.centerX + g.bottomHalfW,
    g.bottomY
  );
  const deckGrad = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
  deckGrad.addColorStop(0, 'rgba(18, 21, 27, 0)');
  deckGrad.addColorStop(0.22, theme.deck[0]);
  deckGrad.addColorStop(0.55, theme.deck[1]);
  deckGrad.addColorStop(1, theme.deck[2]);
  ctx.fillStyle = deckGrad;
  ctx.fill();

  // 2. Alternating lane depth strips
  const stripGrad = horizonFade(ctx, g, '255,255,255', 0.018);
  ctx.fillStyle = stripGrad;
  for (let i = 1; i < LANE_COUNT; i += 2) {
    trapezoidQuadPath(
      ctx,
      layout.topEdges[i],
      layout.topEdges[i + 1],
      g.topY,
      layout.botEdges[i],
      layout.botEdges[i + 1],
      g.bottomY
    );
    ctx.fill();
  }

  // 3. The material: floor grain and lane dividers
  SURFACES[stem](ctx, g);

  // The instrument's own light on the road, and the mount its pads sit in.
  paintRoadLight(ctx, g, theme.glow);
  paintStrikeBed(ctx, g, stem, theme.glow);

  // 4. Kerb beds, just outside the notes
  for (const side of SIDES) {
    strip(ctx, g, side * KERB_IN, side * KERB_OUT, KERB_BEDS[stem], 1);
  }
  if (stem === 'drums') paintHoop(ctx, g);
}
