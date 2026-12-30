/** Note pass 2: the bar that joins the gems of a chord. */
import { getEffectiveLane, projectTimeToDepth } from '../../engine';
import { HighwayGeometry, depthToY, halfWidthAtDepth } from '../geometry';
import { chordMissedRgba, darkRgba, whiteRgba } from '../palette';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED } from '../protocol';
import { lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx, halfSpanAtY, laneCenterX, strokeSegment } from './canvas';
import type { NoteFrame } from './noteFrame';

/** O(log C + K) over the pre-indexed chords, with no per-frame allocation. */
export function drawChordBars(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: NoteFrame): void {
  const { stem, songTime, lookahead, laneCount, stageAlpha, dimFactor } = frame;
  if (stem.chordCount === 0) return;
  const u = g.unitScale;
  const q = g.perspectiveRatio;

  ctx.lineCap = 'round';
  let c = lowerBound(stem.chordSpotTimes, frame.minSearchTime, stem.chordCount);
  for (; c < stem.chordCount; c++) {
    const chordTime = stem.chordSpotTimes[c];
    if (chordTime > frame.maxSearchTime) break;

    // The bar spans only the members that still show a gem.
    const offset = stem.chordMemberOffsets[c];
    const memberCount = stem.chordMemberCounts[c];
    let anyVisible = false;
    let allMissed = true;
    let minLane = 99;
    let maxLane = -1;

    for (let k = 0; k < memberCount; k++) {
      const ni = stem.chordMemberNoteIndices[offset + k];
      const status = frame.isTitle ? 0 : frame.statuses[ni];
      if (status === NOTE_HIT || status === NOTE_HOLDING) continue;
      if (frame.dropped[ni] === 1) continue;
      anyVisible = true;
      if (status !== NOTE_MISSED) allMissed = false;
      const effLane = getEffectiveLane(stem.rawLanes[ni], laneCount, frame.nativeLaneCount);
      if (effLane < minLane) minLane = effLane;
      if (effLane > maxLane) maxLane = effLane;
    }

    if (!anyVisible || minLane >= maxLane) continue;

    const depth = projectTimeToDepth(chordTime, songTime, lookahead, q);
    if (depth <= 0.01 || depth > g.exitCullDepth) continue;

    const scale = halfWidthAtDepth(g, depth) * g.invJudgeHalfW;
    const y = depthToY(g, depth) - 4.8 * scale * u;
    const span = halfSpanAtY(g, y);
    const x1 = laneCenterX(g, span, minLane, laneCount);
    const x2 = laneCenterX(g, span, maxLane, laneCount);
    const barH = Math.max(1.8, 8.2 * scale * u);
    const fade = depth < 0.69 ? depth * 1.45 : 1;

    // Dark casing, then the bar itself.
    const casingW = barH + Math.max(1.0, 3 * scale * u);
    strokeSegment(ctx, x1, y, x2, y, darkRgba(0.80 * fade * stageAlpha), casingW);
    const barStyle = allMissed
      ? chordMissedRgba(0.45 * fade * stageAlpha)
      : whiteRgba(0.90 * fade * dimFactor * stageAlpha);
    strokeSegment(ctx, x1, y, x2, y, barStyle, barH);
  }
  ctx.lineCap = 'butt';
}
