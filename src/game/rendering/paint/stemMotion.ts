/**
 * The stage moves with the music the player is making, and each part moves its
 * own way, so the part being played can be told from the corner of the eye:
 *
 *   drums   stage blinders and a shockwave, a punch on the road's edges
 *   bass    slow swells from the floor and wide ripples along the ground
 *   guitar  strings beside the road that are plucked, strummed and held
 *   piano   upright pillars of light, calm rings, drifting motes
 *
 * It is earned (see earned.ts): the played part only moves for notes that were
 * hit, builds with the streak and goes still on a miss. The recording decides
 * how hard. In Full Band the other parts follow their recordings, as long as the
 * player is keeping up.
 *
 * Nothing here keeps particles: every shape is worked out from the song time and
 * the hits around it, so pause, drills and restarts need no bookkeeping.
 *
 * Two passes, both chosen to stay out of the way of the notes:
 *   `drawBehind` runs before the road deck, which then covers it;
 *   `drawEdges` only touches the strip just outside the kerbs.
 *
 * Budget: sprite blits and a few strokes. Nothing is allocated per frame beyond
 * path work and short-lived closures, and there is no full-screen flashing.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../../types';
import { MOTION_LEVEL_HZ, StemMotionSet, StemMotionTrack } from '../../../model/stemMotion';
import { STEM_THEMES, rgba } from '../atmosphere';
import type { HighwayGeometry } from '../geometry';
import type { StemRenderIndex } from '../sceneBuilder';
import type { Rect } from '../stageModel';
import { drawBesideRoad, stagePieces } from '../stagePieces';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx, halfSpanAtY } from './canvas';
import { KERB_OUT, addStrip } from './edge';
import { FULL_STREAK, PlayedHits, engagementFor, heldLanes, lastAtOrBefore, streakAt } from './earned';
import { GuitarStrings, PLUCK_LIFE, Plucks } from './guitarStrings';

export { lastAtOrBefore };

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
  /** Seconds since the last frame, to ease strength in and out. */
  dt: number;
  /** Note statuses of the played part (see protocol.ts). */
  status: Uint8Array;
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
  /** How many entries of `times` are in use. */
  count: number;
  /** Lanes of each hit, when they are the player's own. */
  lanes: Uint8Array | null;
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
  private played = new PlayedHits();
  private strings = new GuitarStrings();
  private plucks = new Plucks();
  /** The part `engaged` belongs to. */
  private stem: StemId | null = null;
  /** 0..1: how much of the show the player has earned right now. */
  private engaged = 0;
  /** 0..1: the streak toward full strength. */
  private build = 0;
  private held = 0;
  /** What the road leaves visible, for `piecesFor`. */
  private pieces: Rect[] = [];
  private piecesFor: HighwayGeometry | null = null;

  constructor(private createSurface: SurfaceFactory) {}

  setMotion(motion: StemMotionSet | null): void {
    this.motion = motion;
  }

  /** The chart stands in for a part that has not been listened to yet. */
  setChart(chart: Record<StemId, StemRenderIndex> | null): void {
    this.chart = chart;
    this.played.clear();
    this.stem = null;
  }

  invalidate(): void {
    this.sprites.clear();
    this.strings.invalidate();
  }

  /** Big shapes around the road. Call before the deck is drawn. */
  drawBehind(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: MotionFrame): void {
    this.listenToPlayer(frame);
    this.each(ctx, g, frame, {
      drums: this.drumImpact,
      bass: this.bassFloor,
      guitar: this.guitarStrings,
      piano: this.pianoPillars,
    });
  }

  /** What rides the road's outer edges. Call after `drawBehind`, deck and footlights. */
  drawEdges(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: MotionFrame): void {
    this.each(ctx, g, frame, {
      drums: this.drumPunch,
      bass: this.bassEdges,
      guitar: this.guitarEdges,
      piano: null,
    });
  }

  /** Reads what has been hit, and eases the show's strength toward it. */
  private listenToPlayer(frame: MotionFrame): void {
    const { stem, songTime: t, status, dt } = frame;
    if (stem !== this.stem) {
      this.stem = stem;
      this.engaged = 0;
      this.played.clear();
    }
    const notes = this.chart?.[stem];
    const known = notes !== undefined && status.length === notes.count;
    const streak = known ? streakAt(notes, status, t) : 0;
    const target = engagementFor(streak);
    this.engaged += (target - this.engaged) * (1 - Math.exp(-dt * (target > this.engaged ? 16 : 9)));
    if (Math.abs(target - this.engaged) < 0.01) this.engaged = target;
    this.build = Math.min(1, streak / FULL_STREAK);
    this.held = known ? heldLanes(notes, status, t) : 0;
    if (known) this.played.read(notes, status, t, this.motion?.[stem] ?? null);
    else this.played.clear();
  }

  private each(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: MotionFrame,
    draws: Record<StemId, Draw | null>
  ): void {
    const strength = frame.presence * this.engaged;
    if (strength <= 0.02) return;
    const prevAlpha = ctx.globalAlpha;
    const prevBlend = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    for (const stem of SPATIAL_STEM_ORDER) {
      const draw = draws[stem];
      const share = stem === frame.stem ? 1 : frame.fullBand && !frame.lowDetail ? BAND_SHARE : 0;
      if (!draw || share === 0) continue;
      const part = this.part(stem, frame.songTime);
      if (part) draw(ctx, g, part, frame, share * strength);
    }
    ctx.globalCompositeOperation = prevBlend;
    ctx.globalAlpha = prevAlpha;
  }

  private part(stem: StemId, t: number): Part | null {
    const track = this.motion?.[stem];
    // The played part: only what was hit.
    if (stem === this.stem) {
      const { times, power, lanes, count } = this.played;
      let level = 0;
      if (track) level = levelAt(track, t);
      else if (count > 0) level = 0.7 * Math.exp(-Math.max(0, t - times[count - 1]) / 0.4);
      if (this.held) level = Math.max(level, 0.5);
      return { times, power, lanes, count, level };
    }
    if (track) {
      const { times, power } = track;
      return { times, power, lanes: null, count: times.length, level: levelAt(track, t) };
    }
    const notes = this.chart?.[stem];
    if (!notes || notes.count === 0) return null;
    const last = lastAtOrBefore(notes.spotTimes, t);
    const level = last < 0 ? 0 : 0.7 * Math.exp(-(t - notes.spotTimes[last]) / 0.4);
    return { times: notes.spotTimes, power: null, lanes: null, count: notes.count, level };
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
    for (let i = lastAtOrBefore(part.times, t, part.count); i >= 0 && shown < most; i--) {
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

  /** A stage lamp seen head on: white hot, then the drums' red-orange. */
  private lamp(): AnyCanvas {
    return this.sprite('lamp', 128, 128, (c) => {
      const { glow, spark } = STEM_THEMES.drums;
      const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.24, rgba(spark, 0.95));
      grad.addColorStop(0.4, rgba(glow, 0.35));
      grad.addColorStop(1, rgba(glow, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 128, 128);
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

  /** `blit` for a big glow that lies mostly under the road (drawn before the deck). */
  private blitBesideRoad(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    sprite: AnyCanvas,
    cx: number,
    cy: number,
    w: number,
    h: number,
    alpha: number
  ): void {
    if (alpha <= 0.008 || w < 1 || h < 1) return;
    if (this.piecesFor !== g) {
      this.piecesFor = g;
      this.pieces = stagePieces(g, Math.floor(g.w * g.dpr), Math.floor(g.h * g.dpr));
    }
    ctx.globalAlpha = Math.min(1, alpha);
    drawBesideRoad(ctx, sprite, this.pieces, g.dpr, cx - w / 2, cy - h / 2, w, h);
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

  // ---- Drums: impact -------------------------------------------------------

  private drumImpact: Draw = (ctx, g, part, f, weight) => {
    const blade = this.blade('drums');
    const lamp = this.lamp();
    const s = Math.max(0.65, g.unitScale);
    const horizon = g.topY + 2 * s;
    // In the open air above the road; only accents reach it.
    const high = g.topY - Math.min(120 * s, g.h * 0.12);
    this.hits(part, f.songTime, 0.3, 0.42, (i, p, power) => {
      const out = 1 - (1 - p) ** 3;
      const alpha = weight * power * (1 - p) ** 1.15;
      // A window too shallow for it would only show the tips of the wave.
      const rows = power >= 0.72 && high > 24 * s ? 2 : 1;
      for (let row = 0; row < rows; row++) {
        const y = row ? high : horizon;
        const room = g.w / 2;
        const length = Math.max(90, room * 0.85);
        const head = out * (room + length * 0.35);
        const height = (row ? 34 : 50) * s * (0.6 + 0.4 * power);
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
          ctx.fillRect(-3 * s, -height * 0.4, 3 * s, height * 0.8);
          ctx.restore();
        }
      }
      // The blinders, on the side the stroke was played.
      const flash = weight * power * punchStrength(part.times, part.power, i, 0.42) * (1 - p) ** 2;
      const mask = part.lanes ? part.lanes[i] : 1 << this.laneAt('drums', part.times[i], i);
      const y = g.isCompact ? g.topY - Math.max(54, g.h * 0.075) : g.topY + g.depthSpan * 0.14;
      const reach = g.isCompact ? g.w * 0.32 : halfSpanAtY(g, y) * KERB_OUT + 165 * s;
      // A longer streak lights a wider bank.
      const columns = this.build >= 0.5 && !f.lowDetail ? 3 : 2;
      const gap = 36 * s;
      for (const side of [-1, 1]) {
        if (!(mask & (side < 0 ? 0b0011 : 0b1100))) continue;
        const x = g.centerX + side * reach;
        this.blit(ctx, lamp, x, y, 230 * s, 170 * s, flash * 0.45);
        for (let n = 0; n < columns * 2; n++) {
          const dx = ((n % columns) - (columns - 1) / 2) * gap;
          const dy = (n < columns ? -0.5 : 0.5) * gap;
          this.blit(ctx, lamp, x + dx, y + dy, 72 * s, 72 * s, flash * 1.25);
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
    this.blitBesideRoad(
      ctx,
      g,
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
      this.blitBesideRoad(ctx, g, glow, x, g.judgeY, size, size * 1.3, weight * 0.34 * level);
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

  // ---- Guitar: strings -----------------------------------------------------

  private guitarStrings: Draw = (ctx, g, part, f, weight) => {
    this.plucks.reset();
    this.hits(part, f.songTime, PLUCK_LIFE, 0.22, (i, p, power) => {
      const mask = part.lanes ? part.lanes[i] : 1 << this.laneAt('guitar', part.times[i], i);
      this.plucks.add(mask, p * PLUCK_LIFE, 0.4 + 0.6 * power, (i & 1) === 0);
    });
    this.strings.draw(
      ctx,
      g,
      {
        plucks: this.plucks,
        held: f.stem === 'guitar' ? this.held : 0,
        songTime: f.songTime,
        weight,
        lowDetail: f.lowDetail,
      },
      this.glow('guitar')
    );
  };

  /** The kerbs hum for as long as a sustain is held. */
  private guitarEdges: Draw = (ctx, g, _part, f, weight) => {
    if (f.stem !== 'guitar' || !this.held) return;
    const shimmer = 0.8 + 0.2 * Math.sin(f.songTime * 13);
    this.edges(ctx, g, 0.03, rgba(STEM_THEMES.guitar.line, 1), weight * 0.35 * shimmer);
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
    this.hits(part, f.songTime, 1.8, 0.62, (_i, p, power) => {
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
