/**
 * The moving half of each instrument's road edge. The still half (the kerb bed
 * and floor grain) is cached by deck.ts; this draws what travels with the song
 * and the two rails that frame it.
 *
 *   drums   a chrome hoop (bed) with one tension lug per beat
 *   bass    a thick rolling wave rail, one cycle every two beats
 *   guitar  ivory neck binding, drawn with its moving board (guitarBoard.ts)
 *   piano   a lacquered case rim (bed, pianoRim.ts) with a glint on each beat
 *
 * Everything that crosses the road stays inside the kerbs, so the only lines
 * across the lanes are still the beat lines.
 */
import { projectTimeToDepth } from '../../engine';
import { SPATIAL_STEM_ORDER, StemId } from '../../types';
import type { HighwayGeometry } from '../geometry';
import { SongRenderIndex, lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx } from './canvas';
import { KERB_IN, KERB_OUT, addStrip, depthY, edgeX, horizonFade } from './edge';
import { addBothSides } from './pianoRim';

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
  /** The song's beats, for the piano's glints. Null leaves its rim still. */
  song: Pick<SongRenderIndex, 'beats' | 'beatIsDownbeat' | 'beatCount'> | null;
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
    { at: KERB_OUT, rgb: '214,222,230', alpha: 0.4, width: 1.2 },
    { at: KERB_IN, rgb: '255,107,69', alpha: 0.75, width: 1.6 },
  ],
  bass: [
    { at: KERB_OUT, rgb: '139,124,255', alpha: 0.28, width: 5 },
    { at: KERB_IN, rgb: '139,124,255', alpha: 0.5, width: 3 },
  ],
  guitar: [
    { at: KERB_OUT, rgb: '134,96,66', alpha: 0.75, width: 1.6 },
    { at: KERB_IN, rgb: '14,8,5', alpha: 0.9, width: 1.4 },
  ],
  piano: [
    { at: KERB_OUT, rgb: '190,212,244', alpha: 0.32, width: 1.2 },
    { at: KERB_IN, rgb: '200,214,236', alpha: 0.4, width: 1.2 },
  ],
};

const DUCKED_RGB = '224,90,71';
/** Stage light catching the piano's lacquer: the part's ice blue. */
const GLINT = '#8FC4FF';
/**
 * A glint's soft falloff, as stacked pieces: [share of its length, from, to,
 * alpha]. Longest and faintest first, all centred on the beat.
 */
const GLINT_LAYERS = [
  [1, 0.992, 1.05, 0.08],
  [0.62, 1.002, 1.038, 0.12],
  [0.3, 1.012, 1.028, 0.24],
] as const;
const SIDES = [-1, 1] as const;
const KERB_MID = (KERB_IN + KERB_OUT) / 2;
/** Nearest the horizon anything is drawn. */
const MIN_DEPTH = 0.03;
const WAVE_SAMPLES = 160;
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
      if (stem === 'drums') this.drawLugs(ctx, g, frame, alpha);
      else if (stem === 'bass') this.drawWave(ctx, g, frame, alpha);
      else if (stem === 'piano') this.drawGlints(ctx, g, frame, alpha);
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

  /** Rounded chrome lugs on the shell, travelling with the beat. */
  private drawLugs(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const at = 0.99;
    const half = 0.017;
    const length = frame.beatSec * 0.22;
    this.eachPeriod(frame, frame.beatSec, (beat) => {
      this.band(ctx, g, frame, beat, beat + length, at - half, at + half, '#BFC8D4', alpha);
      if (frame.lowDetail) return;
      this.disc(ctx, g, frame, beat, at, half, '#BFC8D4', alpha);
      this.disc(ctx, g, frame, beat + length, at, half, '#EEF2F7', alpha);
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

  /**
   * The key under each beat line lights as the beat comes down the road. Only
   * the front of the white key, which no black key covers.
   */
  /** A short run of light along the lacquer for each beat, brighter on the bar. */
  private drawGlints(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: KerbFrame, alpha: number): void {
    const song = frame.song;
    if (!song) return;
    const length = frame.beatSec * 0.6;
    let i = lowerBound(song.beats, frame.songTime - frame.lookahead * 0.4, song.beatCount);
    for (; i < song.beatCount; i++) {
      const beat = song.beats[i];
      if (beat > frame.songTime + frame.lookahead) break;
      const strength = alpha * (song.beatIsDownbeat[i] === 1 ? 1 : 0.55);
      for (const [share, f0, f1, layerAlpha] of GLINT_LAYERS) {
        const half = (length * share) / 2;
        const near = Math.min(this.depthOf(g, frame, beat - half), g.bottomDepth);
        const far = Math.max(this.depthOf(g, frame, beat + half), MIN_DEPTH);
        if (near <= far) continue;
        ctx.beginPath();
        addBothSides(ctx, g, f0, f1, far, near);
        ctx.globalAlpha = strength * layerAlpha * Math.min(1, far / 0.4);
        ctx.fillStyle = GLINT;
        ctx.fill();
        if (frame.lowDetail) break;
      }
    }
  }
}
