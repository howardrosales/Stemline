/**
 * The moving half of each instrument's road edge. The still half (the kerb bed
 * and floor grain) is cached by deck.ts; this draws what travels with the song
 * and the two rails that frame it.
 *
 *   drums   ribbed steel and rivets
 *   bass    a thick rolling wave rail, one cycle every two beats
 *   guitar  brass fret wires and pearl inlays
 *   piano   a keyboard: ivory keys (bed) with grouped black keys
 *
 * Everything that crosses the road stays inside the kerbs, so the only lines
 * across the lanes are still the beat lines.
 */
import { projectTimeToDepth } from '../../engine';
import { SPATIAL_STEM_ORDER, StemId } from '../../types';
import type { HighwayGeometry } from '../geometry';
import { AnyCanvasCtx } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, depthY, edgeX, horizonFade } from './edge';

export interface KerbFrame {
  songTime: number;
  lookahead: number;
  beatSec: number;
  firstBeat: number;
  /** 0..1, how far the played part is ducked. */
  duck: number;
  /** 0..1, how much the run has built the road. Thickens the rails. */
  energy: number;
  /** Set on devices that keep missing frames: drops the smallest details. */
  lowDetail: boolean;
}

interface Rail {
  at: number;
  rgb: string;
  alpha: number;
  width: number;
}

/** Outer rail first, then the inner one, which turns red while ducked. */
const RAILS: Record<StemId, readonly [Rail, Rail]> = {
  drums: [
    { at: KERB_OUT, rgb: '214,222,230', alpha: 0.85, width: 2.6 },
    { at: KERB_IN, rgb: '255,107,69', alpha: 0.85, width: 2 },
  ],
  bass: [
    { at: KERB_OUT, rgb: '139,124,255', alpha: 0.28, width: 5 },
    { at: KERB_IN, rgb: '139,124,255', alpha: 0.5, width: 3 },
  ],
  guitar: [
    { at: KERB_OUT, rgb: '222,172,88', alpha: 0.85, width: 2.4 },
    { at: KERB_IN, rgb: '255,176,58', alpha: 0.8, width: 2.6 },
  ],
  piano: [
    { at: KERB_OUT, rgb: '232,242,255', alpha: 0.9, width: 1.4 },
    { at: KERB_IN, rgb: '169,203,232', alpha: 0.9, width: 1.6 },
  ],
};

const DUCKED_RGB = '224,90,71';
const SIDES = [-1, 1] as const;
const KERB_MID = (KERB_IN + KERB_OUT) / 2;
const KERB_W = KERB_OUT - KERB_IN;
/** Nearest the horizon anything is drawn. */
const MIN_DEPTH = 0.03;
const WAVE_SAMPLES = 160;
/** White keys after which a black key sits, counting from C. */
const HAS_BLACK_KEY = [true, true, false, true, true, true, false];

const mod = (v: number, n: number) => ((v % n) + n) % n;

export class Kerbs {
  private rails = {} as Record<StemId, [CanvasGradient, CanvasGradient]>;
  private ducked: CanvasGradient | null = null;
  private bassGlow: CanvasGradient | null = null;
  private bassCore: CanvasGradient | null = null;
  private bassHot: CanvasGradient | null = null;
  private waveDepth = new Float32Array(WAVE_SAMPLES);
  private waveAt = new Float32Array(WAVE_SAMPLES);
  private waveCount = 0;

  get duckedRail(): CanvasGradient | null {
    return this.ducked;
  }

  /** Call after a resize. */
  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    for (const stem of SPATIAL_STEM_ORDER) {
      const [outer, inner] = RAILS[stem];
      this.rails[stem] = [
        horizonFade(ctx, g, outer.rgb, outer.alpha),
        horizonFade(ctx, g, inner.rgb, inner.alpha),
      ];
    }
    this.ducked = horizonFade(ctx, g, DUCKED_RGB, 0.9);
    this.bassGlow = horizonFade(ctx, g, '105,84,255', 0.3);
    this.bassCore = horizonFade(ctx, g, '139,124,255', 0.95);
    this.bassHot = horizonFade(ctx, g, '222,216,255', 0.9);
  }

  /**
   * `weights` holds how much of each material is showing, in stem order. Only
   * one is above zero except while a switch is blending over.
   */
  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, weights: Float32Array, frame: KerbFrame): void {
    const prevAlpha = ctx.globalAlpha;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      const weight = weights[i];
      if (weight < 0.02) continue;
      const stem = SPATIAL_STEM_ORDER[i];
      const alpha = weight * (1 - 0.3 * frame.duck);
      if (stem === 'drums') this.drawRibs(ctx, g, frame, alpha);
      else if (stem === 'bass') this.drawWave(ctx, g, frame, alpha);
      else if (stem === 'guitar') this.drawFrets(ctx, g, frame, alpha);
      else this.drawKeys(ctx, g, frame, alpha);
      this.drawRails(ctx, g, stem, frame, weight);
    }
    ctx.globalAlpha = prevAlpha;
  }

  private drawRails(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    stem: StemId,
    frame: KerbFrame,
    weight: number
  ): void {
    const specs = RAILS[stem];
    const grow = Math.max(0.6, g.unitScale) * (1 + 0.6 * frame.energy);
    for (let r = 0; r < 2; r++) {
      const rail = specs[r];
      const red = r === 1 && frame.duck > 0.15;
      ctx.beginPath();
      for (const side of SIDES) {
        ctx.moveTo(g.centerX + side * rail.at * g.topHalfW, g.topY);
        ctx.lineTo(g.centerX + side * rail.at * g.bottomHalfW, g.bottomY);
      }
      ctx.strokeStyle = red && this.ducked ? this.ducked : this.rails[stem][r];
      ctx.lineWidth = rail.width * grow;
      ctx.globalAlpha = weight * (red ? 0.72 + 0.28 * frame.duck : 1 - 0.65 * frame.duck);
      ctx.stroke();
    }
  }

  /**
   * Calls `paint` for every `period` of song in view, with the index of that
   * period counted from the song's first beat.
   */
  private eachPeriod(
    frame: KerbFrame,
    period: number,
    paint: (start: number, index: number) => void
  ): void {
    const first = Math.floor((frame.songTime - frame.lookahead * 0.6 - frame.firstBeat) / period);
    const last = Math.ceil((frame.songTime + frame.lookahead - frame.firstBeat) / period);
    for (let k = first; k <= last; k++) paint(frame.firstBeat + k * period, k);
  }

  private depthOf(g: HighwayGeometry, frame: KerbFrame, time: number): number {
    return projectTimeToDepth(time, frame.songTime, frame.lookahead, g.perspectiveRatio);
  }

  /**
   * Fills the stretch of both kerbs that passes between two song times, from
   * `f0` to `f1` across. Fades in from the horizon.
   */
  private band(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: KerbFrame,
    from: number,
    to: number,
    f0: number,
    f1: number,
    style: string,
    alpha: number
  ): void {
    const near = Math.min(this.depthOf(g, frame, from), g.bottomDepth);
    const far = Math.max(this.depthOf(g, frame, to), MIN_DEPTH);
    if (near <= far) return;
    ctx.beginPath();
    addStrip(ctx, g, -f1, -f0, far, near);
    addStrip(ctx, g, f0, f1, far, near);
    ctx.globalAlpha = alpha * Math.min(1, far / 0.24);
    ctx.fillStyle = style;
    ctx.fill();
  }

  /** A flat disc lying on both kerbs. */
  private disc(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: KerbFrame,
    time: number,
    at: number,
    radius: number,
    style: string,
    alpha: number
  ): void {
    const depth = this.depthOf(g, frame, time);
    if (depth < 0.12 || depth > g.bottomDepth) return;
    const rx = radius * (g.topHalfW + depth * g.halfWDiff);
    const y = depthY(g, depth);
    ctx.beginPath();
    for (const side of SIDES) {
      const x = edgeX(g, depth, side * at);
      ctx.moveTo(x + rx, y);
      ctx.ellipse(x, y, rx, rx * 0.55, 0, 0, Math.PI * 2);
    }
    ctx.globalAlpha = alpha * Math.min(1, depth / 0.24);
    ctx.fillStyle = style;
    ctx.fill();
  }

  private drawRibs(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const period = frame.beatSec / 4;
    this.eachPeriod(frame, period, (start) => {
      this.band(ctx, g, frame, start, start + period * 0.36, KERB_IN, KERB_OUT, '#A6B1BE', alpha);
      this.band(ctx, g, frame, start - period * 0.24, start, KERB_IN, KERB_OUT, '#07090B', alpha * 0.85);
    });
    if (frame.lowDetail) return;
    this.eachPeriod(frame, frame.beatSec, (beat) => {
      this.disc(ctx, g, frame, beat, KERB_OUT, 0.017, '#F2F6FA', alpha);
      this.disc(ctx, g, frame, beat, KERB_IN, 0.012, '#FFD2C2', alpha);
    });
  }

  private drawWave(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const step = frame.beatSec / 8;
    const first = Math.floor((frame.songTime - frame.lookahead * 0.6 - frame.firstBeat) / step);
    const last = Math.ceil((frame.songTime + frame.lookahead - frame.firstBeat) / step);
    let n = 0;
    // Far to near. Samples are anchored to song time, so the wave never shimmers.
    for (let k = last; k >= first && n < WAVE_SAMPLES; k--) {
      const depth = this.depthOf(g, frame, frame.firstBeat + k * step);
      if (depth < MIN_DEPTH) continue;
      if (depth > g.bottomDepth + 0.15) break;
      this.waveDepth[n] = depth;
      this.waveAt[n] = KERB_MID + 0.038 * Math.sin((mod(k, 16) / 16) * Math.PI * 2);
      n++;
    }
    this.waveCount = n;
    if (n < 2) return;
    ctx.globalAlpha = alpha;
    if (!frame.lowDetail) this.fillWave(ctx, g, 0.05, this.bassGlow);
    this.fillWave(ctx, g, 0.023, this.bassCore);
    this.fillWave(ctx, g, 0.006, this.bassHot);
  }

  /** A ribbon of road-relative thickness, so it narrows with distance like the road. */
  private fillWave(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    half: number,
    style: CanvasGradient | null
  ): void {
    if (!style) return;
    const n = this.waveCount;
    ctx.beginPath();
    for (const side of SIDES) {
      for (let i = 0; i < n; i++) {
        const depth = this.waveDepth[i];
        const x = edgeX(g, depth, side * (this.waveAt[i] - half));
        if (i === 0) ctx.moveTo(x, depthY(g, depth));
        else ctx.lineTo(x, depthY(g, depth));
      }
      for (let i = n - 1; i >= 0; i--) {
        const depth = this.waveDepth[i];
        ctx.lineTo(edgeX(g, depth, side * (this.waveAt[i] + half)), depthY(g, depth));
      }
      ctx.closePath();
    }
    ctx.fillStyle = style;
    ctx.fill();
  }

  private drawFrets(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const period = frame.beatSec / 2;
    this.eachPeriod(frame, period, (start, k) => {
      this.band(ctx, g, frame, start, start + period * 0.11, KERB_IN, KERB_OUT, '#F3CE82', alpha);
      this.band(ctx, g, frame, start - period * 0.1, start, KERB_IN, KERB_OUT, '#120903', alpha * 0.9);
      // One inlay in the middle of every other fret, a pair on each fourth beat.
      if (frame.lowDetail || mod(k, 2) !== 0) return;
      const middle = start + period * 0.55;
      if (mod(k, 8) === 0) {
        this.disc(ctx, g, frame, middle, KERB_MID - 0.03, 0.022, '#FFF0D2', alpha);
        this.disc(ctx, g, frame, middle, KERB_MID + 0.03, 0.022, '#FFF0D2', alpha);
      } else {
        this.disc(ctx, g, frame, middle, KERB_MID, 0.032, '#FFF0D2', alpha);
      }
    });
  }

  private drawKeys(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const key = frame.beatSec / 2;
    const blackEnd = KERB_IN + KERB_W * 0.64;
    this.eachPeriod(frame, key, (start, k) => {
      // The gap between two white keys.
      this.band(ctx, g, frame, start + key * 0.95, start + key * 1.03, KERB_IN, KERB_OUT, '#15171C', alpha);
      if (!HAS_BLACK_KEY[mod(k, 7)]) return;
      this.band(ctx, g, frame, start + key * 0.66, start + key * 1.34, KERB_IN, blackEnd, '#07080B', alpha);
      if (frame.lowDetail) return;
      this.band(ctx, g, frame, start + key * 0.72, start + key * 1.28, KERB_IN + 0.012, KERB_IN + 0.028, '#6E7C8F', alpha);
    });
  }
}
