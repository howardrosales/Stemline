/**
 * The stage moves with the music, and each part moves its own way, so the part
 * being played can be told from the corner of the eye:
 *
 *   drums   instant sideways shockwaves and a punch on the road's edges
 *   bass    slow swells from the floor and wide ripples along the ground
 *   guitar  slanted light streaks sweeping across, sparks while notes ring
 *   piano   upright pillars of light, calm rings, drifting motes
 *
 * Nothing here keeps particles: every shape is worked out from the song time and
 * the hits around it, so pause, drills and restarts need no bookkeeping.
 *
 * Two passes, both chosen to stay out of the way of the notes:
 *   `drawBehind` runs before the road deck, which then covers it;
 *   `drawEdges` only touches the strip just outside the kerbs.
 *
 * Budget: sprite blits and a few strokes. Nothing is allocated per frame beyond
 * path work, and there is no full-screen flashing.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../../types';
import { MOTION_LEVEL_HZ, StemMotionSet, StemMotionTrack } from '../../../model/stemMotion';
import { STEM_THEMES, rgba } from '../atmosphere';
import type { HighwayGeometry } from '../geometry';
import type { StemRenderIndex } from '../sceneBuilder';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx, halfSpanAtY } from './canvas';
import { KERB_OUT, addStrip, depthY, edgeX } from './edge';

const TAU = Math.PI * 2;
/** How strongly a locked-in full band adds the other three parts. */
export const BAND_SHARE = 0.4;
/** No effect outlives this many hits, so a drum roll cannot pile up. */
const MAX_LIVE = 10;

export interface MotionFrame {
  stem: StemId;
  songTime: number;
  fullBand: boolean;
  /** 0..1, lowered while the part is muted by a miss: the room goes still too. */
  presence: number;
  lowDetail: boolean;
}

/** Index of the last entry at or before `t`, or -1. */
export function lastAtOrBefore(times: ArrayLike<number>, t: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/** The part's loudness 0..1 at a song time. */
export function levelAt(track: StemMotionTrack, t: number): number {
  const i = Math.floor(t * MOTION_LEVEL_HZ);
  return i >= 0 && i < track.level.length ? track.level[i] / 255 : 0;
}

/** Repeatable 0..1 scatter. */
const scatter = (n: number) => {
  const v = Math.sin(n * 91.345) * 47453.21;
  return v - Math.floor(v);
};

interface Part {
  /** Hit times and strengths: from the audio, or from the chart until it is read. */
  times: ArrayLike<number>;
  power: Float32Array | null;
  level: number;
}

/** Bright edge flashes this far apart hit at full strength; closer ones are damped. */
const CALM_GAP_SEC = 0.4;

/**
 * 0.3..1: how hard the drum punch at `index` may flash. A fast roll must not
 * strobe, so a hit soon after another strong one is held well back.
 */
export function punchStrength(
  times: ArrayLike<number>,
  power: ArrayLike<number> | null,
  index: number,
  floor: number
): number {
  for (let i = index - 1; i >= 0; i--) {
    const gap = times[index] - times[i];
    if (gap >= CALM_GAP_SEC) return 1;
    if (gap > 0 && (!power || power[i] >= floor)) return 0.3 + 0.7 * (gap / CALM_GAP_SEC) ** 2;
  }
  return 1;
}

type Draw = (ctx: AnyCanvasCtx, g: HighwayGeometry, part: Part, f: MotionFrame, weight: number) => void;

export class StemMotionFx {
  private motion: StemMotionSet | null = null;
  private chart: Record<StemId, StemRenderIndex> | null = null;
  private sprites = new Map<string, AnyCanvas>();

  constructor(private createSurface: SurfaceFactory) {}

  setMotion(motion: StemMotionSet | null): void {
    this.motion = motion;
  }

  /** The chart stands in for a part that has not been listened to yet. */
  setChart(chart: Record<StemId, StemRenderIndex> | null): void {
    this.chart = chart;
  }

  invalidate(): void {
    this.sprites.clear();
  }

  /** Big shapes around the road. Call before the deck is drawn. */
  drawBehind(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: MotionFrame): void {
    this.each(ctx, g, frame, {
      drums: this.drumShockwaves,
      bass: this.bassFloor,
      guitar: this.guitarStreaks,
      piano: this.pianoPillars,
    });
  }

  /** What rides the road's outer edges. Call after the deck and footlights. */
  drawEdges(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: MotionFrame): void {
    this.each(ctx, g, frame, {
      drums: this.drumPunch,
      bass: this.bassEdges,
      guitar: this.guitarSparks,
      piano: null,
    });
  }

  private each(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: MotionFrame,
    draws: Record<StemId, Draw | null>
  ): void {
    if (frame.presence <= 0.02) return;
    const prevAlpha = ctx.globalAlpha;
    const prevBlend = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    for (const stem of SPATIAL_STEM_ORDER) {
      const draw = draws[stem];
      const share = stem === frame.stem ? 1 : frame.fullBand && !frame.lowDetail ? BAND_SHARE : 0;
      if (!draw || share === 0) continue;
      const part = this.part(stem, frame.songTime);
      if (part) draw(ctx, g, part, frame, share * frame.presence);
    }
    ctx.globalCompositeOperation = prevBlend;
    ctx.globalAlpha = prevAlpha;
  }

  private part(stem: StemId, t: number): Part | null {
    const track = this.motion?.[stem];
    if (track) return { times: track.times, power: track.power, level: levelAt(track, t) };
    const notes = this.chart?.[stem];
    if (!notes || notes.count === 0) return null;
    const last = lastAtOrBefore(notes.spotTimes, t);
    const level = last < 0 ? 0 : 0.7 * Math.exp(-(t - notes.spotTimes[last]) / 0.4);
    return { times: notes.spotTimes, power: null, level };
  }

  /** Calls `fn` for the recent hits that are still showing, newest first. */
  private hits(
    part: Part,
    t: number,
    life: number,
    floor: number,
    fn: (index: number, progress: number, power: number) => void,
    most = MAX_LIVE
  ): void {
    let shown = 0;
    let previous = Number.NaN;
    for (let i = lastAtOrBefore(part.times, t); i >= 0 && shown < most; i--) {
      const time = part.times[i];
      const age = t - time;
      if (age >= life) return;
      const power = part.power ? part.power[i] : 0.75;
      // Chart chords share a time: one hit.
      if (power < floor || time === previous) continue;
      previous = time;
      shown++;
      fn(i, age / life, power);
    }
  }

  /** The lane charted at this moment, or a scatter when the chart is silent there. */
  private laneAt(stem: StemId, time: number, index: number): number {
    const notes = this.chart?.[stem];
    if (notes) {
      const i = lastAtOrBefore(notes.spotTimes, time + 0.07);
      if (i >= 0 && Math.abs(notes.spotTimes[i] - time) < 0.08) return notes.rawLanes[i] % 4;
    }
    return Math.floor(scatter(index) * 4);
  }

  // ---- Sprites -------------------------------------------------------------

  private sprite(
    key: string,
    w: number,
    h: number,
    paint: (c: AnyCanvasCtx) => void
  ): AnyCanvas {
    let sprite = this.sprites.get(key);
    if (!sprite) {
      sprite = this.createSurface(w, h);
      const c = get2dCtx(sprite, true);
      if (c) paint(c);
      this.sprites.set(key, sprite);
    }
    return sprite;
  }

  /** A soft round glow in one stem's colour. */
  private glow(stem: StemId): AnyCanvas {
    return this.sprite(`glow|${stem}`, 128, 128, (c) => {
      const color = STEM_THEMES[stem].glow;
      const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, rgba(color, 1));
      grad.addColorStop(0.45, rgba(color, 0.45));
      grad.addColorStop(1, rgba(color, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 128, 128);
    });
  }

  /**
   * A thin blade of light, hot in the middle line and fading toward `tail`
   * (x = 0). The head is at the right end.
   */
  private blade(stem: StemId): AnyCanvas {
    return this.sprite(`blade|${stem}`, 256, 32, (c) => {
      const { glow, spark } = STEM_THEMES[stem];
      for (const [half, color, alpha] of [
        [16, glow, 0.22],
        [8, glow, 0.5],
        [3, spark, 1],
        [1, [255, 255, 255] as const, 0.9],
      ] as const) {
        const grad = c.createLinearGradient(0, 0, 256, 0);
        grad.addColorStop(0, rgba(color, 0));
        grad.addColorStop(0.8, rgba(color, alpha));
        grad.addColorStop(1, rgba(color, 0));
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(0, 16);
        c.lineTo(210, 16 - half);
        c.lineTo(256, 16);
        c.lineTo(210, 16 + half);
        c.closePath();
        c.fill();
      }
    });
  }

  /** An upright shaft with soft sides and ends. */
  private pillar(): AnyCanvas {
    return this.sprite('pillar', 32, 256, (c) => {
      const { glow, spark } = STEM_THEMES.piano;
      for (const [x, w, color, alpha] of [
        [0, 32, glow, 0.2],
        [6, 20, glow, 0.35],
        [13, 6, spark, 0.9],
      ] as const) {
        const grad = c.createLinearGradient(0, 0, 0, 256);
        grad.addColorStop(0, rgba(color, 0));
        grad.addColorStop(0.35, rgba(color, alpha * 0.7));
        grad.addColorStop(0.82, rgba(color, alpha));
        grad.addColorStop(1, rgba(color, 0));
        c.fillStyle = grad;
        c.fillRect(x, 0, w, 256);
      }
    });
  }

  private blit(
    ctx: AnyCanvasCtx,
    sprite: AnyCanvas,
    cx: number,
    cy: number,
    w: number,
    h: number,
    alpha: number
  ): void {
    if (alpha <= 0.008 || w < 1 || h < 1) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, cx - w / 2, cy - h / 2, w, h);
  }

  /** Both strips just outside the kerbs, `width` in half widths. */
  private edges(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    width: number,
    color: string,
    alpha: number
  ): void {
    if (alpha <= 0.008) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = color;
    ctx.beginPath();
    for (const side of [-1, 1]) {
      addStrip(ctx, g, side * (KERB_OUT + 0.005), side * (KERB_OUT + width), 0.12, g.bottomDepth);
    }
    ctx.fill();
  }

  // ---- Drums: tight and sideways -------------------------------------------

  private drumShockwaves: Draw = (ctx, g, part, f, weight) => {
    const blade = this.blade('drums');
    const s = Math.max(0.65, g.unitScale);
    // Three heights: in the open air, where the road ends, and beside the road.
    const rows = [g.topY - Math.min(120 * s, g.h * 0.12), g.topY + 2 * s, g.topY + g.depthSpan * 0.42];
    this.hits(part, f.songTime, 0.3, 0.42, (_i, p, power) => {
      const out = 1 - (1 - p) ** 3;
      const alpha = weight * power * (1 - p) ** 1.15;
      for (let row = 0; row < rows.length; row++) {
        const y = rows[row];
        // Rows level with the road start at its edge; higher ones at the centre.
        const inner = row === 2 ? halfSpanAtY(g, y) * KERB_OUT : 0;
        const room = g.w / 2 - inner;
        if (room < 12) continue;
        const length = Math.max(90, room * 0.85);
        const head = inner + out * (room + length * 0.35);
        const height = (row === 1 ? 52 : 38) * s * (0.6 + 0.4 * power);
        for (const side of [-1, 1]) {
          ctx.save();
          ctx.translate(g.centerX + side * head, y);
          ctx.scale(side, 1);
          ctx.globalAlpha = Math.min(1, alpha);
          ctx.drawImage(blade, -length, -height / 2, length, height);
          // A second, tighter pass makes the core bite.
          ctx.drawImage(blade, -length * 0.6, -height * 0.25, length * 0.6, height * 0.5);
          // The crisp front of the wave.
          ctx.fillStyle = rgba(STEM_THEMES.drums.line, 1);
          ctx.fillRect(-4 * s, -height * 0.75, 4 * s, height * 1.5);
          ctx.restore();
        }
      }
    });
  };

  private drumPunch: Draw = (ctx, g, part, f, weight) => {
    this.hits(part, f.songTime, 0.16, 0.42, (i, p, power) => {
      const strength = punchStrength(part.times, part.power, i, 0.42);
      const hit = weight * power * strength * (1 - p) ** 2;
      this.edges(ctx, g, 0.06 + 0.12 * power * (1 - p), rgba(STEM_THEMES.drums.spark, 1), hit * 0.85);
    });
  };

  // ---- Bass: slow, heavy, along the ground ---------------------------------

  private bassFloor: Draw = (ctx, g, part, f, weight) => {
    const level = part.level;
    const glow = this.glow('bass');
    const floorY = g.topY + g.depthSpan * 0.34;
    // The room breathes: a wide, low body of light that grows with the note.
    this.blit(
      ctx,
      glow,
      g.centerX,
      floorY,
      g.w * (0.8 + 0.8 * level),
      g.depthSpan * (0.35 + 0.7 * level),
      weight * (0.04 + 0.36 * level)
    );
    // On phones the road covers the lower corners, so there is nothing to light.
    for (const x of g.isCompact || f.lowDetail ? [] : [0, g.w]) {
      const size = Math.min(g.w, g.h) * (0.5 + 0.7 * level);
      this.blit(ctx, glow, x, g.judgeY, size, size * 1.3, weight * 0.34 * level);
    }
    // Ripples spreading over the floor from under the road.
    const cy = g.topY + g.depthSpan * 0.3;
    const { glow: color, spark } = STEM_THEMES.bass;
    this.hits(part, f.songTime, 1.5, 0.3, (_i, p, power) => {
      const rx = g.topHalfW * 1.4 + (1 - (1 - p) ** 2) * g.w * 0.72;
      const ry = Math.min(rx * 0.24, g.depthSpan * 0.52);
      const alpha = weight * power * (1 - p) ** 1.2 * Math.min(1, p * 10);
      const thick = (14 + 30 * p) * Math.max(0.65, g.unitScale);
      ctx.beginPath();
      // The near half, plus a little of each shoulder: it lies on the ground.
      ctx.ellipse(g.centerX, cy, rx, ry, 0, -0.08, Math.PI + 0.08);
      ctx.globalAlpha = alpha * 0.42;
      ctx.strokeStyle = rgba(color, 1);
      ctx.lineWidth = thick;
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.5;
      ctx.strokeStyle = rgba(spark, 1);
      ctx.lineWidth = thick * 0.2;
      ctx.stroke();
      // Wide strokes are the costly part: only the newest few ripples.
    }, f.lowDetail ? 2 : 3);
  };

  private bassEdges: Draw = (ctx, g, part, _f, weight) => {
    const level = part.level;
    if (level < 0.04) return;
    const color = rgba(STEM_THEMES.bass.glow, 1);
    this.edges(ctx, g, 0.04 + 0.14 * level, color, weight * 0.26 * level);
    this.edges(ctx, g, 0.02 + 0.04 * level, color, weight * 0.34 * level);
  };

  // ---- Guitar: slanted sweeps and sustain sparks ---------------------------

  private guitarStreaks: Draw = (ctx, g, part, f, weight) => {
    const blade = this.blade('guitar');
    // A narrow screen needs longer, thicker, steeper strokes to read at all.
    const s = Math.max(g.isCompact ? 1 : 0.65, g.unitScale);
    const life = 0.72;
    this.hits(part, f.songTime, life, 0.28, (i, p, power) => {
      const dir = i & 1 ? 1 : -1;
      const length = Math.max(g.w * 0.72, g.h * 0.45);
      const travel = g.w + length;
      const x = (dir > 0 ? 0 : g.w) + dir * p * travel;
      // A different height each stroke, around where the road ends.
      // Phones have their open air well above the road; wide screens beside it.
      const base = g.isCompact
        ? g.topY - g.h * (0.06 + scatter(i) * 0.16)
        : g.topY + (scatter(i) - 0.55) * g.h * 0.24;
      const tilt = g.isCompact ? -0.38 : -0.26;
      const y = base + (p - 0.5) * travel * Math.tan(tilt);
      const alpha = weight * (0.6 + 0.4 * power) * Math.sin(Math.PI * Math.min(1, p * 0.9 + 0.08));
      const height = (34 + 40 * power) * s;
      ctx.save();
      ctx.translate(x, Math.max(30, y));
      ctx.scale(dir, 1);
      ctx.rotate(tilt);
      ctx.globalAlpha = Math.min(1, alpha);
      ctx.drawImage(blade, -length, -height / 2, length, height);
      ctx.drawImage(blade, -length * 0.55, -height * 0.22, length * 0.55, height * 0.44);
      // A thinner echo underneath reads as a strum.
      ctx.globalAlpha = Math.min(1, alpha * 0.55);
      ctx.drawImage(blade, -length * 0.9, height * 0.55, length * 0.75, height * 0.55);
      ctx.restore();
    });
  };

  private guitarSparks: Draw = (ctx, g, part, f, weight) => {
    const level = part.level;
    if (level < 0.1) return;
    const { spark, glow } = STEM_THEMES.guitar;
    const t = f.songTime;
    const shimmer = 0.8 + 0.2 * Math.sin(t * 13);
    this.edges(ctx, g, 0.035, rgba(glow, 1), weight * 0.75 * level * shimmer);

    const count = f.lowDetail ? 7 : 16;
    const s = Math.max(0.65, g.unitScale);
    ctx.strokeStyle = rgba(spark, 1);
    ctx.lineCap = 'round';
    for (let n = 0; n < count * 2; n++) {
      const side = n & 1 ? 1 : -1;
      const run = (scatter(n) + t * (0.5 + 0.35 * scatter(n + 40))) % 1;
      const depth = 0.14 + run * (g.bottomDepth - 0.14);
      const flick = 0.5 + 0.5 * Math.sin(t * 11 + n * 2.4);
      const reach = KERB_OUT + 0.02 + run * 0.22 * scatter(n + 80);
      const x = edgeX(g, depth, side * reach);
      const y = depthY(g, depth);
      const size = (7 + 18 * depth * level) * s;
      ctx.globalAlpha = Math.min(1, weight * level * (0.35 + 0.65 * flick));
      ctx.lineWidth = Math.max(1, 2.4 * s * depth);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + side * size * 0.8, y - size);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  };

  // ---- Piano: upright and calm ---------------------------------------------

  private pianoPillars: Draw = (ctx, g, part, f, weight) => {
    const pillar = this.pillar();
    const glow = this.glow('piano');
    const s = Math.max(0.65, g.unitScale);
    const bottom = g.topY + g.depthSpan * 0.3;
    // Low keys stand on the left, high on the right, clear of the road's end.
    const places = [0.07, 0.23, 0.77, 0.93];

    this.hits(part, f.songTime, 1.4, 0.22, (i, p, power) => {
      const lane = this.laneAt('piano', part.times[i], i);
      const x = g.w * places[lane] + (scatter(i) - 0.5) * g.w * 0.06;
      const rise = Math.min(1, p * 16);
      const alpha = weight * (0.35 + 0.65 * power) * rise * (1 - p) ** 1.7;
      const width = (30 + 30 * power) * s;
      this.blit(ctx, pillar, x, bottom / 2, width, bottom, alpha);
      this.blit(ctx, glow, x, bottom - g.depthSpan * 0.1, width * 3, width * 1.5, alpha * 0.7);
      if (f.lowDetail) return;
      // Motes settle upward and fade, long after the note.
      for (let m = 0; m < 3; m++) {
        const drift = scatter(i * 7 + m);
        const y = bottom - g.depthSpan * 0.1 - (drift * 0.35 + p * 0.5) * bottom;
        const mx = x + (scatter(i * 11 + m) - 0.5) * width * 2.2 + Math.sin(p * TAU + m) * 5 * s;
        this.blit(ctx, glow, mx, y, 12 * s, 12 * s, weight * (1 - p) * rise);
      }
    });

    // Harmonic rings around the far end of the road.
    ctx.strokeStyle = rgba(STEM_THEMES.piano.spark, 1);
    ctx.lineWidth = Math.max(1.2, 2 * s);
    const cy = g.topY - 6 * s;
    this.hits(part, f.songTime, 1.8, 0.45, (_i, p, power) => {
      const radius = 24 * s + (1 - (1 - p) ** 2) * Math.min(g.w * 0.46, 360);
      const alpha = weight * power * 0.55 * (1 - p) ** 1.5 * Math.min(1, p * 12);
      for (const ratio of [1, 0.68]) {
        ctx.globalAlpha = alpha * ratio;
        ctx.beginPath();
        ctx.arc(g.centerX, cy, radius * ratio, 0, TAU);
        ctx.stroke();
      }
    });
  };
}
