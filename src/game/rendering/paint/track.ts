/** The lines on the road that are drawn live: outer rails and the beat grid. */
import { projectTimeToDepth } from '../../engine';
import type { StemId } from '../../types';
import { STEM_THEMES, rgba } from '../atmosphere';
import { HighwayGeometry, depthToY, halfWidthAtDepth } from '../geometry';
import { redRailRgba, whiteRgba } from '../palette';
import { SongRenderIndex, lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx, strokeSegment } from './canvas';

/** Road depth at which a beat line has finished fading in. */
const GRID_FADE_DEPTH = 0.45;

export class Track {
  // Cached gradients and colours, following the canvas size and the venue.
  private railNormal: CanvasGradient | null = null;
  private railDuckedGrad: CanvasGradient | null = null;
  private tintStem: StemId | null = null;
  private gridColors = { faint: '', strong: '' };

  get duckedRail(): CanvasGradient | null {
    return this.railDuckedGrad;
  }

  /** Call after a resize. The venue's tint is rebuilt on the next `ensureTint`. */
  buildGradients(ctx: AnyCanvasCtx, g: HighwayGeometry): void {
    const ducked = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    ducked.addColorStop(0, 'rgba(224, 90, 71, 0)');
    ducked.addColorStop(0.22, 'rgba(224, 90, 71, 0.40)');
    ducked.addColorStop(1, 'rgba(224, 90, 71, 0.40)');
    this.railDuckedGrad = ducked;
    this.railNormal = null;
  }

  /** Rail gradient and beat-line tint follow the venue. */
  ensureTint(ctx: AnyCanvasCtx, g: HighwayGeometry, stem: StemId): void {
    if (this.tintStem === stem && this.railNormal) return;
    this.tintStem = stem;
    const theme = STEM_THEMES[stem];
    const rail = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    rail.addColorStop(0, rgba(theme.rail, 0));
    rail.addColorStop(0.22, rgba(theme.rail, 0.62));
    rail.addColorStop(1, rgba(theme.rail, 0.62));
    this.railNormal = rail;
    this.gridColors = { faint: rgba(theme.line, 0.13), strong: rgba(theme.line, 0.36) };
  }

  /** Outer edge rails: fade from 0 at the horizon and shift warmer/dimmer when ducked. */
  drawRails(ctx: AnyCanvasCtx, g: HighwayGeometry, duck: number, roadEnergy: number): void {
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(g.centerX + side * g.topHalfW, g.topY);
      ctx.lineTo(g.centerX + side * g.bottomHalfW, g.bottomY);
    }
    // The rails thicken as the road is built.
    ctx.lineWidth = Math.max(1.2, 2 * g.unitScale) * (1 + 0.9 * roadEnergy);
    if (duck > 0.15 && this.railDuckedGrad) {
      ctx.globalAlpha = 0.72 + duck * 0.28;
      ctx.strokeStyle = this.railDuckedGrad;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (this.railNormal) {
      ctx.globalAlpha = 1 - duck * 0.65;
      ctx.strokeStyle = this.railNormal;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      const railAlpha = 0.28 * (1 - duck * 0.65);
      ctx.strokeStyle = duck > 0.15 ? redRailRgba(0.28 * duck + 0.12) : whiteRgba(railAlpha);
      ctx.stroke();
    }
  }

  /**
   * Beat and downbeat lines. Lines still fading in near the horizon are stroked
   * one by one; all full-opacity lines are batched into two strokes.
   */
  drawGrid(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    song: SongRenderIndex,
    songTime: number,
    lookahead: number
  ): void {
    if (song.beatCount === 0) return;
    const u = g.unitScale;
    const q = g.perspectiveRatio;
    const minSearchTime = songTime - lookahead * 1.1;
    const maxSearchTime = songTime + lookahead * 1.05;
    const startIdx = lowerBound(song.beats, minSearchTime, song.beatCount);

    let hasFullBeats = false;
    let hasFullDownbeats = false;

    for (let i = startIdx; i < song.beatCount; i++) {
      const beatTime = song.beats[i];
      if (beatTime > maxSearchTime) break;

      const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
      if (depth <= 0.01 || depth > g.bottomDepth) continue;

      const isDownbeat = song.beatIsDownbeat[i] === 1;
      if (depth >= GRID_FADE_DEPTH) {
        if (isDownbeat) hasFullDownbeats = true;
        else hasFullBeats = true;
        continue;
      }

      const y = depthToY(g, depth);
      const halfW = halfWidthAtDepth(g, depth);
      const scale = halfW * g.invJudgeHalfW;
      const t = depth / GRID_FADE_DEPTH;
      const fade = t * t;

      strokeSegment(
        ctx,
        g.centerX - halfW,
        y,
        g.centerX + halfW,
        y,
        isDownbeat ? whiteRgba(0.30 * fade) : whiteRgba(0.10 * fade),
        isDownbeat ? Math.max(0.9, 2.4 * scale * u) : Math.max(0.65, 1.2 * scale * u)
      );
    }

    /** Strokes every full-opacity line of one kind as a single path. */
    const strokeBatch = (downbeats: boolean, style: string, width: number) => {
      ctx.beginPath();
      for (let i = startIdx; i < song.beatCount; i++) {
        const beatTime = song.beats[i];
        if (beatTime > maxSearchTime) break;
        if ((song.beatIsDownbeat[i] === 1) !== downbeats) continue;
        const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
        if (depth < GRID_FADE_DEPTH || depth > g.bottomDepth) continue;
        const y = depthToY(g, depth);
        const halfW = halfWidthAtDepth(g, depth);
        ctx.moveTo(g.centerX - halfW, y);
        ctx.lineTo(g.centerX + halfW, y);
      }
      ctx.strokeStyle = style;
      ctx.lineWidth = width;
      ctx.stroke();
    };

    if (hasFullBeats) strokeBatch(false, this.gridColors.faint, Math.max(0.75, 1.2 * u));
    if (hasFullDownbeats) strokeBatch(true, this.gridColors.strong, Math.max(1.0, 2.2 * u));
  }
}
