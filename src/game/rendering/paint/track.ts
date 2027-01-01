/** The beat grid. Lines stop at the kerbs, which carry their own markings. */
import { projectTimeToDepth } from '../../engine';
import type { StemId } from '../../types';
import { STEM_THEMES, rgba } from '../atmosphere';
import { HighwayGeometry, depthToY, halfWidthAtDepth } from '../geometry';
import { whiteRgba } from '../palette';
import { SongRenderIndex, lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx, strokeSegment } from './canvas';
import { KERB_IN } from './edge';

/** Road depth at which a beat line has finished fading in. */
const GRID_FADE_DEPTH = 0.45;

export class Track {
  // Beat-line colours, following the stem.
  private tintStem: StemId | null = null;
  private gridColors = { faint: '', strong: '' };

  ensureTint(stem: StemId): void {
    if (this.tintStem === stem) return;
    this.tintStem = stem;
    const theme = STEM_THEMES[stem];
    this.gridColors = { faint: rgba(theme.line, 0.13), strong: rgba(theme.line, 0.36) };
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
      const halfW = halfWidthAtDepth(g, depth) * KERB_IN;
      const scale = (halfW / KERB_IN) * g.invJudgeHalfW;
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
        const halfW = halfWidthAtDepth(g, depth) * KERB_IN;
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
