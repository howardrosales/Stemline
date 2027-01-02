/**
 * The guitar highway is the neck itself, and it travels with the song:
 *
 *   board    rosewood grain, scrolled at exactly note speed
 *   frets    nickel fret wire on every beat (these are the guitar's beat lines)
 *   inlays   pearl dots between frets, a pair every other bar
 *   binding  one ivory strip down each side, with side dots that travel too
 *   strings  one steel string per lane; a played string rings in its lane colour
 *
 * Gold is deliberately absent here. The warm, bright light is left to the
 * effects a player earns (footlights, side strings).
 *
 * Budget: the grain is painted once into a tile, then laid on the road in thin
 * rows. Everything that stands still (shading, binding, strings) is painted once
 * into one layer and copied over. Per frame that leaves the rows, the frets and
 * one copy. Both caches are rebuilt only on resize.
 */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry } from '../geometry';
import { laneRgba } from '../palette';
import type { SongRenderIndex } from '../sceneBuilder';
import { lowerBound } from '../sceneBuilder';
import { projectTimeToDepth } from '../../engine';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx, halfSpanAtY } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, depthY, edgeX, horizonFade } from './edge';

/** The grain tile, and the song time one tile covers. */
const TILE_W = 512;
const TILE_H = 1024;
/** Extra rows repeating the top of the tile, so a row never has to wrap. */
const TILE_PAD = 256;
const TILE_SEC = 1.7;
/** Road depth by which the board has finished fading in from the horizon. */
const FADE_DEPTH = 0.3;
/** Height of one row of grain, in CSS pixels. */
const ROW_PX = 2.5;
const ROW_PX_LOW = 6;

const BINDING_OUT = KERB_IN + 0.034;
const SIDE_DOT_AT = (BINDING_OUT + KERB_OUT) / 2;
/** Half width of each lane's string in road half widths, thickest on the left. */
export const STRING_GAUGE = [0.0092, 0.0076, 0.0062, 0.005] as const;
const SIDES = [-1, 1] as const;
/** Rows of copies used to hug the road's slanted edges. */
const BLIT_BANDS = 8;
const TAU = Math.PI * 2;

const mod = (v: number, n: number) => ((v % n) + n) % n;
const laneAt = (lane: number) => ((lane + 0.5) / LANE_COUNT) * 2 - 1;

/** A repeatable 0..1 value, so the wood looks the same on every repaint. */
function noise(i: number): number {
  const v = Math.sin(i * 12.9898) * 43758.5453;
  return v - Math.floor(v);
}

/** How far ahead of now (as a share of the lookahead) a road depth shows. */
export function remAtDepth(depth: number, q: number): number {
  return (1 - depth) / (depth * (q - 1) + 1);
}

/** Paints one tileable length of rosewood. */
function paintGrain(c: AnyCanvasCtx): void {
  c.fillStyle = '#2B1B14';
  c.fillRect(0, 0, TILE_W, TILE_H + TILE_PAD);

  /** Draws a shape at its place and again wherever it crosses the tile's seam. */
  const wrapped = (paint: (dy: number) => void) => {
    for (let k = -1; k <= 1; k++) paint(k * TILE_H);
  };

  // Broad lengthwise colour, the boards' own stripes.
  for (let n = 0; n < 26; n++) {
    const x = noise(n) * TILE_W;
    const w = 8 + noise(n + 40) * 46;
    c.fillStyle = n % 2 ? 'rgba(12,6,4,0.22)' : 'rgba(112,68,44,0.13)';
    c.fillRect(x - w / 2, 0, w, TILE_H + TILE_PAD);
  }
  // Figure: long soft patches. These are what the eye follows down the road.
  for (let n = 0; n < 70; n++) {
    const x = noise(n + 100) * TILE_W;
    const y = noise(n + 200) * TILE_H;
    const rx = 10 + noise(n + 300) * 44;
    const ry = 34 + noise(n + 400) * 110;
    c.fillStyle = n % 3 ? 'rgba(10,5,3,0.2)' : 'rgba(150,96,62,0.12)';
    wrapped((dy) => {
      for (const shrink of [1, 0.6]) {
        c.beginPath();
        c.ellipse(x, y + dy, rx * shrink, ry * shrink, 0, 0, TAU);
        c.fill();
      }
    });
  }
  // Grain lines, gently wandering.
  c.lineCap = 'round';
  for (let n = 0; n < 340; n++) {
    const x = noise(n + 500) * TILE_W;
    const y = noise(n + 900) * TILE_H;
    const len = 50 + noise(n + 1300) * 260;
    const bend = (noise(n + 1700) - 0.5) * 16;
    c.strokeStyle = n % 4 === 0 ? 'rgba(158,104,68,0.32)' : 'rgba(8,4,2,0.46)';
    c.lineWidth = 0.8 + noise(n + 2100) * 2.2;
    wrapped((dy) => {
      c.beginPath();
      c.moveTo(x, y + dy);
      c.quadraticCurveTo(x + bend, y + dy + len / 2, x + bend * 0.3, y + dy + len);
      c.stroke();
    });
  }
  // Open pores, the short dark flecks of rosewood.
  for (let n = 0; n < 750; n++) {
    const x = noise(n + 2500) * TILE_W;
    const y = noise(n + 3700) * TILE_H;
    const len = 4 + noise(n + 4900) * 13;
    c.fillStyle = n % 6 === 0 ? 'rgba(170,122,88,0.2)' : 'rgba(6,3,1,0.38)';
    wrapped((dy) => c.fillRect(x, y + dy, 1.6, len));
  }
}

export interface BoardFrame {
  /** Places the frets and inlays: the real song time. */
  songTime: number;
  /** Places the grain; held at 0 while venue motion is off. */
  grainTime: number;
  lookahead: number;
  song: SongRenderIndex | null;
  /** 0..1, how much of the guitar road is showing (blends on a part switch). */
  weight: number;
  pressedMask: number;
  /** Per lane, 1 right after a hit and fading. */
  laneGlow: ArrayLike<number>;
  /** Seconds, for a ringing string. */
  clock: number;
  lowDetail: boolean;
}

export class GuitarBoard {
  private tile: AnyCanvas | null = null;
  private fades: Record<string, CanvasGradient> = {};
  /** The still parts of the neck, and whether they match the current size. */
  private neck: AnyCanvas | null = null;
  private neckStale = true;

  constructor(private createSurface: SurfaceFactory) {}

  /** Drops the cached tile (phones discard canvas memory in the background). */
  invalidate(): void {
    this.tile = null;
    this.neck = null;
    this.neckStale = true;
  }

  /** Call after a resize. */
  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    this.neckStale = true;
    const fade = (rgb: string, alpha: number) => horizonFade(ctx, g, rgb, alpha);
    this.fades = {
      edgeShade: fade('0,0,0', 0.3),
      sheen: fade('255,226,200', 0.028),
      groove: fade('0,0,0', 0.38),
      sideWood: fade('30,18,12', 1),
      sideLight: fade('128,86,56', 0.38),
      binding: fade('184,174,154', 0.88),
      bindingLight: fade('232,225,208', 0.6),
      purfling: fade('8,5,3', 0.9),
      shadow: fade('0,0,0', 0.5),
      steel: fade('146,140,132', 0.88),
      glint: fade('232,230,224', 0.68),
    };
  }

  private grain(): AnyCanvas {
    if (!this.tile) {
      this.tile = this.createSurface(TILE_W, TILE_H + TILE_PAD);
      const c = get2dCtx(this.tile, false);
      if (c) paintGrain(c);
    }
    return this.tile;
  }

  private strip(ctx: AnyCanvasCtx, g: HighwayGeometry, f0: number, f1: number, key: string): void {
    ctx.beginPath();
    addStrip(ctx, g, f0, f1, 0, g.bottomDepth);
    ctx.fillStyle = this.fades[key];
    ctx.fill();
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, f: BoardFrame): void {
    if (f.weight < 0.02) return;
    const prevAlpha = ctx.globalAlpha;
    this.drawGrain(ctx, g, f);
    if (f.song) this.drawFrets(ctx, g, f, f.song);
    ctx.globalAlpha = f.weight;
    this.drawNeck(ctx, g);
    for (let lane = 0; lane < LANE_COUNT; lane++) {
      const energy = Math.min(1, Math.max(f.laneGlow[lane] ?? 0, f.pressedMask & (1 << lane) ? 1 : 0));
      if (energy > 0.04) this.drawRinging(ctx, g, f, lane, energy);
    }
    ctx.globalAlpha = prevAlpha;
  }

  /** Shading, lane grooves, binding and strings: they lie over the frets. */
  private paintNeck(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    for (const side of SIDES) {
      this.strip(ctx, g, side * (KERB_IN - 0.17), side * KERB_IN, 'edgeShade');
      this.strip(ctx, g, side * (KERB_IN - 0.08), side * KERB_IN, 'edgeShade');
    }
    this.strip(ctx, g, -0.3, 0.3, 'sheen');
    for (let i = 1; i < LANE_COUNT; i++) {
      const at = (i / LANE_COUNT) * 2 - 1;
      this.strip(ctx, g, at - 0.005, at + 0.005, 'groove');
    }
    this.drawEdges(ctx, g);
    for (let lane = 0; lane < LANE_COUNT; lane++) {
      const mid = laneAt(lane);
      const gauge = STRING_GAUGE[lane];
      this.strip(ctx, g, mid + gauge * 0.6, mid + gauge * 2.6, 'shadow');
      this.strip(ctx, g, mid - gauge, mid + gauge, 'steel');
      this.strip(ctx, g, mid - gauge * 0.55, mid - gauge * 0.05, 'glint');
    }
  }

  /** Copies the cached neck over the road, painting it first if needed. */
  private drawNeck(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    if (!this.neck || this.neckStale) {
      this.neck ??= this.createSurface(pw, ph);
      this.neck.width = pw;
      this.neck.height = ph;
      const c = get2dCtx(this.neck, true);
      if (!c) return;
      c.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
      this.paintNeck(c, g);
      this.neckStale = false;
    }
    // Only the pixels the road occupies, cut on whole device pixels.
    const top = Math.max(0, Math.floor(g.topY * g.dpr));
    for (let i = 0; i < BLIT_BANDS; i++) {
      const y0 = top + Math.floor(((ph - top) * i) / BLIT_BANDS);
      const y1 = top + Math.floor(((ph - top) * (i + 1)) / BLIT_BANDS);
      const half = halfSpanAtY(g, y1 / g.dpr) * KERB_OUT + 2;
      const x0 = Math.max(0, Math.floor((g.centerX - half) * g.dpr));
      const w = Math.min(pw, Math.ceil((g.centerX + half) * g.dpr)) - x0;
      const h = y1 - y0;
      if (w <= 0 || h <= 0) continue;
      ctx.drawImage(this.neck, x0, y0, w, h, x0 / g.dpr, y0 / g.dpr, w / g.dpr, h / g.dpr);
    }
  }

  private drawGrain(ctx: AnyCanvasCtx, g: HighwayGeometry, f: BoardFrame): void {
    const tile = this.grain();
    const q = g.perspectiveRatio;
    const dpr = g.dpr;
    const row = (f.lowDetail ? ROW_PX_LOW : ROW_PX) * dpr;
    /** Row of the tile showing at a screen row (device pixels). */
    const texel = (py: number) => {
      const depth = (py / dpr - g.topY) / g.depthSpan;
      return (-(f.grainTime + remAtDepth(depth, q) * f.lookahead) / TILE_SEC) * TILE_H;
    };
    // Devices that miss frames get wider, unsmoothed rows: the cheapest fill.
    const smooth = ctx.imageSmoothingEnabled;
    if (f.lowDetail) ctx.imageSmoothingEnabled = false;
    // Rows are cut on whole device pixels, so they meet without seams.
    const end = Math.ceil(Math.min(g.h, g.bottomY) * dpr);
    let y0 = Math.max(0, Math.round(g.topY * dpr));
    let v0 = texel(y0);
    while (y0 < end) {
      const y1 = Math.min(end, Math.round(y0 + row));
      const v1 = texel(y1);
      const depth = ((y0 + y1) / (2 * dpr) - g.topY) / g.depthSpan;
      const alpha = Math.min(1, depth / FADE_DEPTH);
      if (alpha > 0.01) {
        const half = (g.topHalfW + depth * g.halfWDiff) * (KERB_IN + 0.012);
        ctx.globalAlpha = f.weight * alpha;
        ctx.drawImage(
          tile,
          0,
          mod(v0, TILE_H),
          TILE_W,
          Math.max(0.5, Math.min(TILE_PAD, v1 - v0)),
          g.centerX - half,
          y0 / dpr,
          half * 2,
          (y1 - y0) / dpr
        );
      }
      y0 = y1;
      v0 = v1;
    }
    ctx.imageSmoothingEnabled = smooth;
  }

  /** The neck's rounded side, its binding and the thin black line inside it. */
  private drawEdges(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    for (const side of SIDES) {
      this.strip(ctx, g, side * BINDING_OUT, side * KERB_OUT, 'sideWood');
      this.strip(ctx, g, side * (SIDE_DOT_AT - 0.022), side * (SIDE_DOT_AT + 0.022), 'sideLight');
      this.strip(ctx, g, side * KERB_IN, side * BINDING_OUT, 'binding');
      this.strip(ctx, g, side * (KERB_IN + 0.008), side * (KERB_IN + 0.016), 'bindingLight');
      this.strip(ctx, g, side * (KERB_IN - 0.009), side * KERB_IN, 'purfling');
    }
  }

  /** A pearl dot lying flat on the neck. */
  private dot(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    depth: number,
    at: number,
    radius: number
  ): void {
    const rx = radius * (g.topHalfW + depth * g.halfWDiff);
    const x = edgeX(g, depth, at);
    ctx.moveTo(x + rx, depthY(g, depth));
    ctx.ellipse(x, depthY(g, depth), rx, rx * 0.56, 0, 0, TAU);
  }

  /**
   * Fret wire on every beat and the position markers between them. Both are
   * anchored to the song's own beats, so they move exactly as the notes do.
   */
  private drawFrets(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    f: BoardFrame,
    song: SongRenderIndex
  ): void {
    const q = g.perspectiveRatio;
    const first = Math.max(
      0,
      lowerBound(song.beats, f.songTime - f.lookahead * 0.6, song.beatCount) - 1
    );
    const last = f.songTime + f.lookahead * 1.05;
    for (let i = first; i < song.beatCount; i++) {
      const time = song.beats[i];
      if (time > last) break;
      const depth = projectTimeToDepth(time, f.songTime, f.lookahead, q);
      if (depth > 0.04 && depth < g.bottomDepth) {
        const fade = Math.min(1, depth / 0.4);
        const half = (g.topHalfW + depth * g.halfWDiff) * KERB_IN;
        const y = depthY(g, depth);
        const down = song.beatIsDownbeat[i] === 1;
        const thick = Math.max(1, (down ? 5 : 3.2) * depth * g.unitScale);
        ctx.globalAlpha = f.weight * fade;
        // The shadow the wire throws, the wire, then the light along its crown.
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.fillRect(g.centerX - half, y + thick * 0.5, half * 2, thick * 0.9);
        ctx.fillStyle = down ? 'rgba(196,193,184,0.86)' : 'rgba(156,150,140,0.55)';
        ctx.fillRect(g.centerX - half, y - thick * 0.5, half * 2, thick);
        ctx.fillStyle = down ? 'rgba(250,248,240,0.8)' : 'rgba(230,226,216,0.4)';
        ctx.fillRect(g.centerX - half, y - thick * 0.5, half * 2, Math.max(0.6, thick * 0.3));
      }

      // Markers sit halfway to the next fret, on every other beat.
      if (i % 2 !== 0 || i + 1 >= song.beatCount) continue;
      const middle = projectTimeToDepth(
        (time + song.beats[i + 1]) / 2,
        f.songTime,
        f.lookahead,
        q
      );
      if (middle <= 0.08 || middle >= g.bottomDepth) continue;
      const pair = i % 8 === 4;
      const fade = Math.min(1, middle / 0.4);
      // Inlays lie between lanes, never under a note.
      ctx.beginPath();
      if (pair) {
        this.dot(ctx, g, middle, -0.5, 0.04);
        this.dot(ctx, g, middle, 0.5, 0.04);
      } else {
        this.dot(ctx, g, middle, 0, 0.046);
      }
      ctx.globalAlpha = f.weight * fade * 0.4;
      ctx.fillStyle = '#D5DAD3';
      ctx.fill();
      ctx.beginPath();
      for (const side of SIDES) this.dot(ctx, g, middle, side * SIDE_DOT_AT, 0.017);
      ctx.globalAlpha = f.weight * fade * 0.85;
      ctx.fillStyle = '#CFC6AE';
      ctx.fill();
    }
  }

  /** A played string: a standing wave in the lane's colour, just above the pad. */
  private drawRinging(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    f: BoardFrame,
    lane: number,
    energy: number
  ): void {
    const from = 0.5;
    const to = 1;
    const steps = 20;
    const swing = 0.022 * energy * Math.sin(f.clock * 61 + lane);
    ctx.strokeStyle = laneRgba(lane, 0.75 * energy);
    ctx.lineWidth = Math.max(1.2, 2.4 * g.unitScale);
    for (const dir of SIDES) {
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const depth = from + (to - from) * t;
        const x = edgeX(g, depth, laneAt(lane) + dir * swing * Math.sin(Math.PI * t));
        if (i === 0) ctx.moveTo(x, depthY(g, depth));
        else ctx.lineTo(x, depthY(g, depth));
      }
      ctx.stroke();
    }
  }
}
