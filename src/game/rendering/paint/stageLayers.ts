/**
 * The two full-screen cached layers, venue and road deck, plus the haze that
 * covers a venue change. Each is repainted only when what it shows changes.
 */
import type { LaneCount, StemId } from '../../types';
import { STEM_THEMES, paintVenue } from '../atmosphere';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { PALETTES, StemScene } from '../sceneMood';
import type { VenueView } from '../venueTransition';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx, halfSpanAtY } from './canvas';
import { paintDeck } from './deck';

const DECK_FADE_SEC = 0.3;
/** Rows of blits used to hug the road's slanted edges. */
const BLIT_BANDS = 8;

/** Copies a device-pixel rectangle of a cached layer to the same place. */
function copy(
  ctx: AnyCanvasCtx,
  layer: AnyCanvas,
  dpr: number,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  if (w <= 0 || h <= 0) return;
  ctx.drawImage(layer, x, y, w, h, x / dpr, y / dpr, w / dpr, h / dpr);
}

/**
 * Blits only the pixels the road occupies, cut on whole device pixels so the
 * cached layer lands one to one (no resampling, no seams between rows).
 */
function blitRoad(ctx: AnyCanvasCtx, g: HighwayGeometry, layer: AnyCanvas): void {
  const top = Math.max(0, Math.floor(g.topY * g.dpr));
  const rows = layer.height - top;
  for (let i = 0; i < BLIT_BANDS; i++) {
    const y0 = top + Math.floor((rows * i) / BLIT_BANDS);
    const y1 = top + Math.floor((rows * (i + 1)) / BLIT_BANDS);
    if (y1 <= y0) continue;
    // The road is widest at the bottom of each band.
    const half = halfSpanAtY(g, y1 / g.dpr) + 3;
    const x0 = Math.max(0, Math.floor((g.centerX - half) * g.dpr));
    const x1 = Math.min(layer.width, Math.ceil((g.centerX + half) * g.dpr));
    copy(ctx, layer, g.dpr, x0, y0, x1 - x0, y1 - y0);
  }
}

export class StageLayers {
  private venueCanvas: AnyCanvas | null = null;
  private venueKey = '';
  private deckCanvas: AnyCanvas | null = null;
  private prevDeckCanvas: AnyCanvas | null = null;
  private deckKey = '';
  private deckFade = 0;
  private veils = new Map<string, CanvasGradient>();

  constructor(private createSurface: SurfaceFactory) {}

  /** The road is still blending from its old colours. */
  get fading(): boolean {
    return this.deckFade > 0;
  }

  /** Marks everything stale, so it is repainted when next asked for. */
  markStale(): void {
    this.venueKey = '';
    this.deckKey = '';
    this.veils.clear();
  }

  /** Abandons a colour blend whose old surface can no longer be trusted. */
  cancelFade(): void {
    this.prevDeckCanvas = null;
    this.deckFade = 0;
  }

  dispose(): void {
    this.venueCanvas = null;
    this.deckCanvas = null;
    this.prevDeckCanvas = null;
  }

  private sized(current: AnyCanvas | null, pw: number, ph: number): AnyCanvas {
    if (!current) return this.createSurface(pw, ph);
    if (current.width !== pw || current.height !== ph) {
      current.width = pw;
      current.height = ph;
    }
    return current;
  }

  /** The venue's sky and scenery. Never includes the road. */
  ensureVenue(g: HighwayGeometry, view: VenueView): void {
    const key = `${view.stem}|${view.scene?.key ?? ''}`;
    if (this.venueKey === key && this.venueCanvas) return;
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    this.venueCanvas = this.sized(this.venueCanvas, pw, ph);
    const ctx = get2dCtx(this.venueCanvas, false);
    if (!ctx) return;
    this.venueKey = key;
    ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
    paintVenue(ctx, g, view.stem, this.createSurface, view.scene);
  }

  /**
   * The road surface, on its own layer above everything the venue does, so no
   * effect tints it and no rumble can show a second, shifted copy of it.
   * With `crossfade`, a change of colour only is blended over from the old one.
   */
  ensureDeck(
    g: HighwayGeometry,
    laneCount: LaneCount,
    layout: LaneLayoutCache,
    stem: StemId,
    crossfade: boolean
  ): void {
    const key = `${stem}|${laneCount}`;
    if (this.deckKey === key && this.deckCanvas) return;
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    const recolour =
      this.deckCanvas !== null && this.deckKey.endsWith(`|${laneCount}`) && crossfade;
    if (recolour) {
      const spare = this.prevDeckCanvas;
      this.prevDeckCanvas = this.deckCanvas;
      this.deckCanvas = spare;
      this.deckFade = DECK_FADE_SEC;
    } else {
      this.deckFade = 0;
    }
    this.deckCanvas = this.sized(this.deckCanvas, pw, ph);
    const ctx = get2dCtx(this.deckCanvas, true);
    if (!ctx) return;
    this.deckKey = key;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect?.(0, 0, pw, ph);
    paintDeck(ctx, g, laneCount, layout, STEM_THEMES[stem]);
  }

  /**
   * The cached venue, always in ONE copy. It used to be cut into horizontal
   * strips around the road to save fill, and on GPU canvases the strip borders
   * showed up as hard lines across the sky and haze. One full-frame copy has no
   * borders to show, and is cheap for any GPU.
   */
  drawVenue(ctx: AnyCanvasCtx, g: HighwayGeometry, shaking: boolean): void {
    const layer = this.venueCanvas;
    if (!layer) return;
    // A rumble over-sizes it; otherwise it is copied pixel for pixel.
    if (shaking) ctx.drawImage(layer, -14, -14, g.w + 28, g.h + 28);
    else copy(ctx, layer, g.dpr, 0, 0, layer.width, layer.height);
  }

  /** Draws the road, advancing any colour blend by `dt`. */
  drawDeck(ctx: AnyCanvasCtx, g: HighwayGeometry, dt: number): void {
    if (this.deckFade > 0 && this.prevDeckCanvas && this.deckCanvas) {
      this.deckFade = Math.max(0, this.deckFade - dt);
      blitRoad(ctx, g, this.prevDeckCanvas);
      ctx.globalAlpha = 1 - this.deckFade / DECK_FADE_SEC;
      blitRoad(ctx, g, this.deckCanvas);
      ctx.globalAlpha = 1;
    } else if (this.deckCanvas) {
      blitRoad(ctx, g, this.deckCanvas);
    }
  }

  /** The haze a new venue arrives through, in the colours of the one coming. */
  drawVeil(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    stem: StemId,
    scene: StemScene | undefined,
    alpha: number
  ): void {
    const key = `${stem}|${scene?.palette ?? -1}`;
    let grad = this.veils.get(key);
    if (!grad) {
      const theme = STEM_THEMES[stem];
      const palette = scene ? PALETTES[stem][scene.palette] : undefined;
      const sky = palette?.sky ?? theme.sky;
      const horizon = Math.min(0.85, Math.max(0.1, (g.topY + g.depthSpan * 0.06) / g.h));
      grad = ctx.createLinearGradient(0, 0, 0, g.h);
      grad.addColorStop(0, sky[0]);
      grad.addColorStop(horizon, sky[1]);
      grad.addColorStop(Math.min(1, horizon + 0.35), sky[2]);
      grad.addColorStop(1, sky[2]);
      this.veils.set(key, grad);
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, g.w, g.h);
    ctx.globalAlpha = 1;
  }
}
