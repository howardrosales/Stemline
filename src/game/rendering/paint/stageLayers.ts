/**
 * The cached road deck, repainted only when the stem or the size changes.
 * (The stage behind it caches its own layers, see stageShow.ts.)
 */
import type { StemId } from '../../types';
import { STEM_THEMES } from '../atmosphere';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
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
  private deckCanvas: AnyCanvas | null = null;
  private prevDeckCanvas: AnyCanvas | null = null;
  private deckKey = '';
  private deckFade = 0;

  constructor(private createSurface: SurfaceFactory) {}

  /** The road is still blending from its old colours. */
  get fading(): boolean {
    return this.deckFade > 0;
  }

  /** Marks everything stale, so it is repainted when next asked for. */
  markStale(): void {
    this.deckKey = '';
  }

  /** Abandons a colour blend whose old surface can no longer be trusted. */
  cancelFade(): void {
    this.prevDeckCanvas = null;
    this.deckFade = 0;
  }

  dispose(): void {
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

  /**
   * The road surface, on its own layer above everything the stage does, so no
   * light tints it.
   * With `crossfade`, a change of colour only is blended over from the old one.
   */
  ensureDeck(
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    stem: StemId,
    crossfade: boolean
  ): void {
    const key = stem;
    if (this.deckKey === key && this.deckCanvas) return;
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    const recolour = this.deckCanvas !== null && crossfade;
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
    paintDeck(ctx, g, layout, STEM_THEMES[stem]);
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
}
