/**
 * Paints the static road surface onto its cached layer: the slab, the floor
 * grain of the instrument's material, its lane dividers and the kerb beds.
 * Painted once per part and size, so detail here costs nothing per frame.
 *
 * Floor detail cached here only ever runs along the road. Lines across the lanes
 * would not scroll and could be read as beat lines. The guitar's neck scrolls,
 * so it is drawn live instead (guitarBoard.ts).
 */
import { LANE_COUNT, StemId } from '../../types';
import type { STEM_THEMES } from '../atmosphere';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, horizonFade } from './edge';
import { paintPianoKeys } from './pianoKeys';
import { paintRoadLight, paintStrikeBed } from './strike';

const SIDES = [-1, 1] as const;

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

/**
 * Black piano lacquer: an even sheen down each lane, fine ivory inlays between
 * them and the keyboard's faint reflection along both sides. Mirrored left to
 * right, so nothing on the floor draws the eye away from the notes.
 */
function paintLacquer(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
  for (let lane = 0; lane < LANE_COUNT; lane++) {
    const mid = dividerAt(lane + 0.5);
    strip(ctx, g, mid - 0.18, mid + 0.18, '196,224,255', 0.012);
    strip(ctx, g, mid - 0.09, mid + 0.09, '196,224,255', 0.014);
  }
  for (let i = 1; i < LANE_COUNT; i++) {
    const at = dividerAt(i);
    strip(ctx, g, at - 0.01, at + 0.01, '0,0,0', 0.6);
    strip(ctx, g, at - 0.003, at + 0.003, '232,230,220', 0.24);
  }
  for (const side of SIDES) {
    strip(ctx, g, side * 0.925, side * 0.946, '232,230,220', 0.055);
    strip(ctx, g, side * 0.895, side * 0.925, '232,230,220', 0.022);
  }
}

/** The guitar's neck moves, so none of it is cached here (see guitarBoard.ts). */
const SURFACES: Record<StemId, ((ctx: AnyCanvasCtx, g: HighwayGeometry) => void) | null> = {
  drums: paintRiser,
  bass: paintBassStrings,
  guitar: null,
  piano: paintLacquer,
};

/** What the moving kerb details (kerbs.ts) sit on. The piano's is its keyboard. */
const KERB_BEDS: Record<Exclude<StemId, 'piano'>, string> = {
  drums: '58,26,21',
  bass: '6,5,13',
  guitar: '30,18,12',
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

  // 2. Alternating lane depth strips. The piano's lacquer is even across.
  const stripGrad = horizonFade(ctx, g, '255,255,255', 0.018);
  ctx.fillStyle = stripGrad;
  for (let i = 1; i < LANE_COUNT && stem !== 'piano'; i += 2) {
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
  SURFACES[stem]?.(ctx, g);

  // The instrument's own light on the road, and the mount its pads sit in.
  // The guitar keeps its wood its own colour and has no mount.
  if (stem !== 'guitar') {
    paintRoadLight(ctx, g, theme.glow);
    paintStrikeBed(ctx, g, stem, theme.glow);
  }

  // 4. Kerb beds, just outside the notes
  if (stem === 'piano') {
    paintPianoKeys(ctx, g);
    return;
  }
  for (const side of SIDES) {
    strip(ctx, g, side * KERB_IN, side * KERB_OUT, KERB_BEDS[stem], 1);
  }
  if (stem === 'drums') paintHoop(ctx, g);
}
