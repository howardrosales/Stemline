/**
 * The live lighting over the stage: which zones are lit, where the two
 * spotlights point, and the wash of the part being played.
 *
 * Budget: one copy of the stage, the changing zones copied on top, and a few
 * sprite blits (the room's air is in venueAir.ts). Nothing is allocated per
 * frame, no shadowBlur or filters, no strobing.
 *
 * Two savings that leave the picture as it was:
 *   - zones whose light is steady and dim are baked into a cached `base`, so
 *     they are not blended again every frame;
 *   - nothing under the solid part of the road is copied (stagePieces.ts).
 */
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { STEM_THEMES, rgba } from './atmosphere';
import type { HighwayGeometry } from './geometry';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx } from './paint/canvas';
import { GoldZones, paintStage } from './stageArt';
import { Mood, Rect, StageLayout, stageLayout } from './stageModel';
import { clipToPieces, stagePieces } from './stagePieces';
import { VenueAir } from './venueAir';

const TAU = Math.PI * 2;
/** How fast a zone brightens or dims, per second. */
const ZONE_EASE = 7;
/** How fast the spotlights travel to a new zone, per second. */
const AIM_EASE = 6;
/** How fast the room follows the run's build, per second. */
const ENERGY_EASE = 1.6;
/** At or below this level a zone does not breathe with the beat, so it can be baked. */
const STEADY_LEVEL = 0.5;

export interface ShowFrame {
  stem: StemId;
  fullBand: boolean;
  /** 1 on the beat, decaying toward 0. */
  pulse: number;
  /** Seconds of free-running animation (frozen when motion is off). */
  clock: number;
  /** 0..1, lowered while the part is muted by a miss. */
  presence: number;
  motion: boolean;
}

export class StageShow {
  private dark: AnyCanvas | null = null;
  private lit: AnyCanvas | null = null;
  /** `dark` with the steady zones already laid over it. */
  private base: AnyCanvas | null = null;
  /** Light of each zone as baked into `base`; 0 = drawn live. */
  private baked = new Float32Array(SPATIAL_STEM_ORDER.length);
  private baseStale = true;
  /** The visible stage, and each zone's share of it, in device pixels. */
  private pieces: Rect[] = [];
  private zonePieces: Rect[][] = [];
  private key = '';
  private layout: StageLayout | null = null;
  private level = new Float32Array(SPATIAL_STEM_ORDER.length);
  private target = new Float32Array(SPATIAL_STEM_ORDER.length);
  private aim = new Float32Array(4);
  private aimGoal: readonly number[] | null = null;
  private primed = false;
  private flash = 0;
  /** Bit i set = SPATIAL_STEM_ORDER[i] takes part in the swell. */
  private flashZones = 0;
  private sprites = new Map<string, AnyCanvas>();
  private air: VenueAir;
  private mood: Mood | null = null;
  private energy = 0;
  private energyGoal = 0;
  /** Set when the device cannot hold frame rate: drops the extra beams. */
  lowDetail = false;

  constructor(private createSurface: SurfaceFactory) {
    this.air = new VenueAir(createSurface);
  }

  /** Marks the painted layers stale, so they are repainted when next needed. */
  invalidate(): void {
    this.key = '';
    this.sprites.clear();
    this.air.invalidate();
  }

  dispose(): void {
    this.dark = null;
    this.lit = null;
    this.base = null;
    this.baseStale = true;
    this.key = '';
  }

  /**
   * A swell of light: on one stem's zone when it locks, across the whole stage
   * (full band, end of a run) when no stem is named.
   */
  flare(stem?: StemId): void {
    // A swell already on its way keeps the zones it has.
    if (this.flash <= 0) this.flashZones = 0;
    this.flashZones |= stem
      ? 1 << SPATIAL_STEM_ORDER.indexOf(stem)
      : (1 << SPATIAL_STEM_ORDER.length) - 1;
    this.flash = 1;
  }

  /** A zone or a spotlight is still on its way. */
  get busy(): boolean {
    if (this.flash > 0 || this.energy !== this.energyGoal) return true;
    for (let i = 0; i < this.level.length; i++) {
      if (this.level[i] !== this.target[i]) return true;
    }
    const goal = this.aimGoal;
    return goal !== null && this.aim.some((v, i) => Math.abs(v - goal[i]) > 0.5);
  }

  private sized(current: AnyCanvas | null, pw: number, ph: number): AnyCanvas {
    if (!current) return this.createSurface(pw, ph);
    if (current.width !== pw || current.height !== ph) {
      current.width = pw;
      current.height = ph;
    }
    return current;
  }

  /** Paints the stage for this room, if it is not already in hand. */
  ensure(g: HighwayGeometry, mood: Mood, gold: GoldZones): void {
    let mastered = 0;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (gold[SPATIAL_STEM_ORDER[i]]) mastered |= 1 << i;
    }
    const key = `${g.w}x${g.h}@${g.dpr}|${mood.name}|${mastered}`;
    if (this.key === key) return;
    const layout = stageLayout(g);
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    this.dark = this.sized(this.dark, pw, ph);
    this.lit = this.sized(this.lit, pw, ph);
    const dark = get2dCtx(this.dark, false);
    const lit = get2dCtx(this.lit, true);
    if (!dark || !lit) return;
    // A resized stage has new places to point at: go straight there.
    if (!this.key || this.layout?.stageY !== layout.stageY) this.primed = false;
    this.key = key;
    this.layout = layout;
    this.mood = mood;
    dark.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
    paintStage(dark, g, layout, mood, gold, false);
    lit.setTransform(1, 0, 0, 1, 0, 0);
    lit.clearRect?.(0, 0, pw, ph);
    lit.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
    paintStage(lit, g, layout, mood, gold, true);
    this.pieces = stagePieces(g, pw, ph);
    this.zonePieces = SPATIAL_STEM_ORDER.map((stem) => clipToPieces(layout.zones[stem], this.pieces, g.dpr));
    this.baseStale = true;
  }

  /** Copies device-pixel rectangles of a painted layer to the same place. */
  private copy(ctx: AnyCanvasCtx, layer: AnyCanvas, rects: readonly Rect[], dpr: number): void {
    for (const r of rects) {
      ctx.drawImage(layer, r.x, r.y, r.w, r.h, r.x / dpr, r.y / dpr, r.w / dpr, r.h / dpr);
    }
  }

  /**
   * The layer to start the frame from: `dark` alone when every zone is changing,
   * otherwise `base`, repainted only when a steady zone starts or stops.
   */
  private backdrop(dark: AnyCanvas, lit: AnyCanvas): AnyCanvas {
    let changed = this.baseStale;
    let any = false;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      const level = this.level[i];
      const swelling = this.flash > 0 && (this.flashZones >> i) & 1;
      const steady = level === this.target[i] && level <= STEADY_LEVEL && level > 0.004 && !swelling;
      const bake = steady ? level : 0;
      if (this.baked[i] !== bake) {
        this.baked[i] = bake;
        changed = true;
      }
      any ||= steady;
    }
    if (!any) {
      this.baseStale = changed;
      return dark;
    }
    this.base = this.sized(this.base, dark.width, dark.height);
    if (!changed) return this.base;
    const ctx = get2dCtx(this.base, false);
    if (!ctx) {
      this.baked.fill(0);
      return dark;
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(dark, 0, 0);
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (this.baked[i] === 0) continue;
      ctx.globalAlpha = this.baked[i];
      for (const r of this.zonePieces[i]) {
        ctx.drawImage(lit, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
      }
    }
    ctx.globalAlpha = 1;
    this.baseStale = false;
    return this.base;
  }

  /** Moves the lights toward `targets` (see zoneTargets). */
  update(dt: number, stem: StemId, targets: readonly number[], motion: boolean, energy = 0): void {
    this.energyGoal = energy;
    this.energy += (energy - this.energy) * (motion ? 1 - Math.exp(-dt * ENERGY_EASE) : 1);
    if (Math.abs(energy - this.energy) < 0.006) this.energy = energy;
    const goal = this.layout?.aim[stem] ?? null;
    this.aimGoal = goal;
    this.target.set(targets);
    const snap = !motion || !this.primed;
    const zone = snap ? 1 : 1 - Math.exp(-dt * ZONE_EASE);
    const move = snap ? 1 : 1 - Math.exp(-dt * AIM_EASE);
    for (let i = 0; i < this.level.length; i++) {
      this.level[i] += (this.target[i] - this.level[i]) * zone;
      if (Math.abs(this.target[i] - this.level[i]) < 0.006) this.level[i] = this.target[i];
    }
    if (goal) {
      for (let i = 0; i < 4; i++) {
        this.aim[i] += (goal[i] - this.aim[i]) * move;
        if (Math.abs(goal[i] - this.aim[i]) < 0.5) this.aim[i] = goal[i];
      }
      this.primed = true;
    }
    this.flash = motion ? Math.max(0, this.flash - dt * 1.4) : 0;
  }

  /** A soft round pool of light in one stem's colour. */
  private pool(stem: StemId): AnyCanvas {
    const key = `pool|${stem}`;
    let sprite = this.sprites.get(key);
    if (sprite) return sprite;
    sprite = this.createSurface(128, 128);
    const c = get2dCtx(sprite, true);
    if (c) {
      const glow = STEM_THEMES[stem].glow;
      const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, rgba(glow, 1));
      grad.addColorStop(0.5, rgba(glow, 0.35));
      grad.addColorStop(1, rgba(glow, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 128, 128);
    }
    this.sprites.set(key, sprite);
    return sprite;
  }

  /** A spotlight cone pointing straight down, narrow at the lamp. */
  private beam(stem: StemId): AnyCanvas {
    const key = `beam|${stem}`;
    let sprite = this.sprites.get(key);
    if (sprite) return sprite;
    sprite = this.createSurface(64, 256);
    const c = get2dCtx(sprite, true);
    if (c) {
      const spark = STEM_THEMES[stem].spark;
      // Three nested cones give the edges their softness.
      for (const [half, alpha] of [[32, 0.3], [22, 0.3], [12, 0.35]] as const) {
        const grad = c.createLinearGradient(0, 0, 0, 256);
        grad.addColorStop(0, rgba(spark, alpha));
        grad.addColorStop(0.75, rgba(spark, alpha * 0.45));
        grad.addColorStop(1, rgba(spark, 0));
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(29, 0);
        c.lineTo(35, 0);
        c.lineTo(32 + half, 256);
        c.lineTo(32 - half, 256);
        c.closePath();
        c.fill();
      }
    }
    this.sprites.set(key, sprite);
    return sprite;
  }

  private shine(
    ctx: AnyCanvasCtx,
    sprite: AnyCanvas,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    width: number,
    alpha: number
  ): void {
    const dx = toX - fromX;
    const dy = toY - fromY;
    const length = Math.hypot(dx, dy) * 1.12;
    if (length < 1 || alpha <= 0.004) return;
    ctx.save();
    ctx.translate(fromX, fromY);
    ctx.rotate(Math.atan2(dy, dx) - TAU / 4);
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, -width / 2, 0, width, length);
    ctx.restore();
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: ShowFrame): void {
    const { dark, lit, layout } = this;
    if (!dark || !lit || !layout) return;
    const prevAlpha = ctx.globalAlpha;
    const { pulse, presence, motion, fullBand, stem, clock } = frame;
    this.copy(ctx, this.backdrop(dark, lit), this.pieces, g.dpr);

    // 1. Each changing zone's own light, copied from the lit layer.
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (this.baked[i] !== 0) continue;
      const level = this.level[i];
      const breathe = level > STEADY_LEVEL ? 0.9 + 0.1 * pulse : 1;
      const muted = SPATIAL_STEM_ORDER[i] === stem ? presence : 1;
      const swell = (this.flashZones >> i) & 1 ? this.flash * 0.45 : 0;
      const alpha = Math.min(1, level * breathe * muted + swell);
      if (alpha <= 0.004) continue;
      ctx.globalAlpha = alpha;
      this.copy(ctx, lit, this.zonePieces[i], g.dpr);
    }
    ctx.globalAlpha = prevAlpha;

    // 2. The air of the room, over the gear and under the spotlights.
    if (this.mood) {
      this.air.draw(ctx, g, layout, this.mood, {
        clock,
        pulse,
        energy: this.energy,
        presence,
        lowDetail: this.lowDetail,
      });
    }

    // 3. The wash and the two spotlights on the part being played.
    const [ax, ay, bx, by] = this.aim;
    const u = layout.unit;
    const pool = this.pool(stem);
    const wash = Math.max(g.w * 0.46, 220 * u);
    const spot = Math.max(74, 190 * u);
    const lampY = layout.trussY + 14 * u;
    const sway = motion ? Math.sin(clock * 0.7) * 7 * u : 0;
    for (let side = 0; side < 2; side++) {
      const x = side ? bx : ax;
      const y = side ? by : ay;
      const from = g.w * (side ? 0.88 : 0.12);
      const dir = side ? -1 : 1;
      ctx.globalAlpha = (0.17 + 0.05 * pulse) * presence;
      ctx.drawImage(pool, x - wash / 2, y - wash * 0.36, wash, wash * 0.72);
      ctx.globalAlpha = (0.3 + 0.12 * pulse) * presence;
      ctx.drawImage(pool, x - spot / 2, y - spot * 0.3, spot, spot * 0.6);
      this.shine(ctx, this.beam(stem), from, lampY, x + sway * dir, y, spot * 0.9, (0.8 + 0.2 * pulse) * presence);
    }

    // 4. Full band: every zone gets its own beam.
    if (fullBand && !this.lowDetail) {
      const swing = motion ? Math.sin(clock * 1.1) : 0;
      for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
        const other = SPATIAL_STEM_ORDER[i];
        if (other === stem) continue;
        const [x0, y0, x1, y1] = layout.aim[other];
        const left = i % 2 === 0;
        this.shine(
          ctx,
          this.beam(other),
          g.w * (left ? 0.22 : 0.78),
          lampY,
          (left ? x0 : x1) + swing * 18 * u,
          left ? y0 : y1,
          spot * 0.7,
          0.4 + 0.15 * pulse
        );
      }
    }
    ctx.globalAlpha = prevAlpha;
  }
}
