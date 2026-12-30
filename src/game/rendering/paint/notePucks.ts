/** Note pass 3: the solid 3D note gems, drawn back to front from pooled slots. */
import { getEffectiveLane, projectTimeToDepth } from '../../engine';
import { HighwayGeometry, depthToY, halfWidthAtDepth } from '../geometry';
import { LANE_PALETTE, MISSED_PALETTE } from '../palette';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED } from '../protocol';
import { lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx, halfSpanAtY, laneCenterX, trapezoidQuadPath } from './canvas';
import type { NoteFrame } from './noteFrame';

interface VisibleNoteSlot {
  noteIdx: number;
  centerDepth: number;
  frontDepth: number;
  backDepth: number;
  status: number;
  effLane: number;
}

const INITIAL_SLOTS = 256;

function emptySlot(): VisibleNoteSlot {
  return { noteIdx: 0, centerDepth: 0, frontDepth: 0, backDepth: 0, status: 0, effLane: 0 };
}

export class NotePucks {
  private pool: VisibleNoteSlot[] = [];
  private count = 0;

  constructor() {
    for (let i = 0; i < INITIAL_SLOTS; i++) this.pool.push(emptySlot());
  }

  /** O(log N + K), with no per-note gradient or object allocation. */
  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, frame: NoteFrame): void {
    this.collect(g, frame);
    this.sortBackToFront();
    for (let k = 0; k < this.count; k++) this.drawPuck(ctx, g, frame, this.pool[k]);
    ctx.globalAlpha = 1;
  }

  /** Fills the pool with the gems that are on screen this frame. */
  private collect(g: HighwayGeometry, frame: NoteFrame): void {
    const { stem, songTime, lookahead, halfSpanSec } = frame;
    const q = g.perspectiveRatio;
    const exitCullDepth = g.exitCullDepth;

    this.count = 0;
    let i = lowerBound(stem.spotTimes, frame.minSearchTime, stem.count);
    for (; i < stem.count; i++) {
      const spotTime = stem.spotTimes[i];
      if (spotTime > frame.maxSearchTime) break;

      const status = frame.isTitle ? 0 : frame.statuses[i];
      // A held gem has been struck: the receptor shows the sustain instead.
      if (status === NOTE_HIT || status === NOTE_HOLDING) continue;
      if (frame.dropped[i] === 1) continue;

      const centerDepth = projectTimeToDepth(spotTime, songTime, lookahead, q);
      if (centerDepth <= 0.005 || centerDepth > exitCullDepth) continue;

      const rawBack = projectTimeToDepth(spotTime + halfSpanSec, songTime, lookahead, q);
      const rawFront = projectTimeToDepth(spotTime - halfSpanSec, songTime, lookahead, q);
      if (rawFront <= 0.005 || rawBack > exitCullDepth) continue;

      if (this.count >= this.pool.length) this.pool.push(emptySlot());
      const slot = this.pool[this.count++];
      slot.noteIdx = i;
      slot.centerDepth = centerDepth;
      slot.backDepth = rawBack < 0 ? 0 : rawBack;
      slot.frontDepth = rawFront > exitCullDepth + 0.08 ? exitCullDepth + 0.08 : rawFront;
      slot.status = status;
      slot.effLane = getEffectiveLane(stem.rawLanes[i], frame.laneCount, frame.nativeLaneCount);
    }
  }

  /** Insertion sort: the visible set is tiny and nearly sorted already, and it allocates nothing. */
  private sortBackToFront(): void {
    const pool = this.pool;
    for (let a = 1; a < this.count; a++) {
      const cur = pool[a];
      const curD = cur.centerDepth;
      let b = a - 1;
      while (b >= 0 && pool[b].centerDepth > curD) {
        pool[b + 1] = pool[b];
        b--;
      }
      pool[b + 1] = cur;
    }
  }

  private drawPuck(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: NoteFrame,
    item: VisibleNoteSlot
  ): void {
    const { frontDepth, backDepth, centerDepth, effLane: lane } = item;
    if (frontDepth <= backDepth) return;

    const { laneCount, stageAlpha, dimFactor } = frame;
    const u = g.unitScale;
    const fade = centerDepth < 0.606 ? centerDepth * 1.65 : 1;
    const isMissed = item.status === NOTE_MISSED;
    const pal = isMissed ? MISSED_PALETTE : LANE_PALETTE[lane];

    const frontScale = halfWidthAtDepth(g, frontDepth) * g.invJudgeHalfW;
    const backScale = halfWidthAtDepth(g, backDepth) * g.invJudgeHalfW;
    const frontElev = 10.5 * frontScale * u;
    const backElev = 9.2 * backScale * u;

    // The puck stands up off the road, so it is set down until the MIDDLE of
    // what you see sits on the note's timing position: centred on the line
    // exactly when it should be struck.
    const rawFrontY = depthToY(g, frontDepth);
    const rawBackY = depthToY(g, backDepth);
    const shift = depthToY(g, centerDepth) - (rawBackY - backElev + rawFrontY) / 2;
    const frontY = rawFrontY + shift;
    const backY = rawBackY + shift;
    const capTopY = backY - backElev;
    const capBotY = frontY - frontElev;

    // Each edge takes the lane's width and centre at the row it is DRAWN on,
    // so the sides run true to the lane dividers instead of drifting outward.
    const topSpan = halfSpanAtY(g, capTopY);
    const botSpan = halfSpanAtY(g, capBotY);
    const baseSpan = halfSpanAtY(g, frontY);
    const backCx = laneCenterX(g, topSpan, lane, laneCount);
    const frontCx = laneCenterX(g, botSpan, lane, laneCount);
    const baseCx = laneCenterX(g, baseSpan, lane, laneCount);
    const backHalfW = ((topSpan * 2) / laneCount) * 0.34;
    const frontHalfW = ((botSpan * 2) / laneCount) * 0.35;
    const baseHalfW = ((baseSpan * 2) / laneCount) * 0.34;
    const outlineW = Math.max(0.9, 1.8 * frontScale * u);

    ctx.globalAlpha = stageAlpha * (isMissed ? 0.44 * fade : fade * (0.66 + 0.34 * dimFactor));

    // 1) Deck contact shadow
    trapezoidQuadPath(
      ctx,
      backCx - backHalfW * 1.08,
      backCx + backHalfW * 1.08,
      backY,
      baseCx - baseHalfW * 1.09,
      baseCx + baseHalfW * 1.09,
      frontY + 2.5 * frontScale * u
    );
    ctx.fillStyle = 'rgba(5, 6, 9, 0.72)';
    ctx.fill();

    // 2) Front vertical 3D bevel wall
    trapezoidQuadPath(
      ctx,
      frontCx - frontHalfW,
      frontCx + frontHalfW,
      capBotY,
      baseCx - baseHalfW,
      baseCx + baseHalfW,
      frontY
    );
    ctx.fillStyle = pal.frontWall;
    ctx.fill();
    ctx.strokeStyle = '#07090C';
    ctx.lineWidth = outlineW;
    ctx.stroke();

    // 3) Top cap face
    trapezoidQuadPath(
      ctx,
      backCx - backHalfW,
      backCx + backHalfW,
      capTopY,
      frontCx - frontHalfW,
      frontCx + frontHalfW,
      capBotY
    );
    ctx.fillStyle = pal.base;
    ctx.fill();
    ctx.strokeStyle = '#07090C';
    ctx.lineWidth = outlineW;
    ctx.stroke();

    // 4) Crisp upper specular crest inside top cap
    const capH = capBotY - capTopY;
    if (capH > 1.2) {
      const midBackY = capTopY + capH * 0.14;
      const midFrontY = capTopY + capH * 0.44;
      const midBackCx = backCx + (frontCx - backCx) * 0.14;
      const midFrontCx = backCx + (frontCx - backCx) * 0.44;
      trapezoidQuadPath(
        ctx,
        midBackCx - backHalfW * 0.74,
        midBackCx + backHalfW * 0.74,
        midBackY,
        midFrontCx - frontHalfW * 0.76,
        midFrontCx + frontHalfW * 0.76,
        midFrontY
      );
      ctx.fillStyle = 'rgba(255,255,255,0.34)';
      ctx.fill();
    }

    // 5) Non-hue-only affordance: crisp perspective notch mark on chord members
    if (frame.stem.chordIdx[item.noteIdx] !== -1) {
      const notchY = (capTopY + capBotY) * 0.5;
      const notchCx = (backCx + frontCx) * 0.5;
      const notchHalf = (backHalfW + frontHalfW) * 0.18;
      ctx.fillStyle = 'rgba(11, 13, 16, 0.65)';
      ctx.fillRect(
        notchCx - notchHalf,
        notchY - Math.max(0.8, 1.3 * frontScale * u),
        notchHalf * 2,
        Math.max(1.2, 2.6 * frontScale * u)
      );
    }
  }
}
