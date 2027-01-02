/** Note pass 3: the solid 3D note gems (round drums, rounded bass pads, guitar fret buttons, rounded piano keys), drawn back to front from pooled slots. */
import { projectTimeToDepth } from '../../engine';
import { LANE_COUNT } from '../../types';
import { ABSORB_SEC, AbsorbPool, absorbShape } from './absorb';
import { HighwayGeometry, depthToY, halfWidthAtDepth } from '../geometry';
import { LANE_PALETTE, MISSED_PALETTE } from '../palette';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED } from '../protocol';
import { lowerBound } from '../sceneBuilder';
import { AnyCanvasCtx, halfSpanAtY, laneCenterX } from './canvas';
import type { NoteFrame } from './noteFrame';
import { drawBassNote } from './bassShape';
import { drawNoteFace } from './noteFace';
import { pianoKeyPath } from './pianoShape';
import { DRUM_WALL, drawDrumNote } from './drumShape';
import { drawGuitarNote } from './guitarShape';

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
  private leaving: VisibleNoteSlot = emptySlot();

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

  /** Draws the gems that have just been struck on their way into the pads. */
  drawAbsorbing(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    frame: NoteFrame,
    absorbing: AbsorbPool,
    motion: boolean
  ): void {
    const { stem, songTime, lookahead, halfSpanSec } = frame;
    const q = g.perspectiveRatio;
    // The furthest from the line a hit can be judged, with a little to spare.
    const reach = 0.16 / lookahead;
    for (const slot of absorbing.slots) {
      if (!slot.active) continue;
      const i = slot.noteIdx;
      const status = frame.statuses[i];
      // A restart can put the note back on the road mid-way.
      if (status !== NOTE_HIT && status !== NOTE_HOLDING) {
        slot.active = false;
        continue;
      }
      if (Number.isNaN(slot.from)) {
        const rem = (stem.spotTimes[i] - songTime) / lookahead;
        slot.from = Math.max(-reach, Math.min(reach, rem));
      }
      const shape = absorbShape(slot.age / ABSORB_SEC, motion);
      // Placed in time, like any gem, so it follows the road's perspective.
      const at = slot.from * (1 - shape.travel) * lookahead;
      const item = this.leaving;
      item.noteIdx = i;
      item.centerDepth = projectTimeToDepth(at, 0, lookahead, q);
      item.backDepth = projectTimeToDepth(at + halfSpanSec, 0, lookahead, q);
      item.frontDepth = projectTimeToDepth(at - halfSpanSec, 0, lookahead, q);
      item.status = status;
      item.effLane = stem.rawLanes[i];

      const y = depthToY(g, item.centerDepth);
      const x = laneCenterX(g, halfSpanAtY(g, y), item.effLane);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(shape.scaleX, shape.scaleY);
      ctx.translate(-x, -y);
      this.drawPuck(ctx, g, frame, item, shape.alpha);
      ctx.restore();
    }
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
      slot.effLane = stem.rawLanes[i];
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
    item: VisibleNoteSlot,
    presence = 1
  ): void {
    const { frontDepth, backDepth, centerDepth, effLane: lane } = item;
    if (frontDepth <= backDepth) return;

    const { stageAlpha, dimFactor } = frame;
    const u = g.unitScale;
    const fade = centerDepth < 0.606 ? centerDepth * 1.65 : 1;
    const isMissed = item.status === NOTE_MISSED;
    const pal = isMissed ? MISSED_PALETTE : LANE_PALETTE[lane];
    const alpha = presence * stageAlpha * (isMissed ? 0.44 * fade : fade * (0.66 + 0.34 * dimFactor));

    // Drum notes are round. Same rule as below: the middle of what is seen
    // sits on the note's timing position.
    if (frame.part === 'drums') {
      const noteY = depthToY(g, centerDepth);
      const span = halfSpanAtY(g, noteY);
      const rx = ((span * 2) / LANE_COUNT) * 0.34;
      ctx.globalAlpha = alpha;
      drawDrumNote(ctx, laneCenterX(g, span, lane), noteY - (rx * DRUM_WALL) / 2, rx, pal);
      return;
    }

    // Guitar notes are fret buttons: like the drums, centred on their timing position.
    if (frame.part === 'guitar') {
      const noteY = depthToY(g, centerDepth);
      const span = halfSpanAtY(g, noteY);
      ctx.globalAlpha = alpha;
      drawGuitarNote(
        ctx,
        {
          cx: laneCenterX(g, span, lane),
          cy: noteY,
          laneW: (span * 2) / LANE_COUNT,
          scale: halfWidthAtDepth(g, centerDepth) * g.invJudgeHalfW * u,
        },
        pal
      );
      return;
    }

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
    const backCx = laneCenterX(g, topSpan, lane);
    const frontCx = laneCenterX(g, botSpan, lane);
    const baseCx = laneCenterX(g, baseSpan, lane);
    const backHalfW = ((topSpan * 2) / LANE_COUNT) * 0.34;
    const frontHalfW = ((botSpan * 2) / LANE_COUNT) * 0.35;
    const baseHalfW = ((baseSpan * 2) / LANE_COUNT) * 0.34;
    const outlineW = Math.max(0.9, 1.8 * frontScale * u);

    ctx.globalAlpha = alpha;

    // Bass notes are the rounded pad they land on (see bassShape.ts).
    if (frame.part === 'bass') {
      drawBassNote(
        ctx,
        {
          backCx,
          backHalfW,
          topY: capTopY,
          frontCx,
          frontHalfW,
          botY: capBotY,
          baseCx,
          baseHalfW,
          baseY: frontY,
          scale: frontScale * u,
        },
        pal
      );
      return;
    }

    // 1) Deck contact shadow
    pianoKeyPath(
      ctx,
      backCx,
      backHalfW * 1.08,
      backY,
      baseCx,
      baseHalfW * 1.09,
      frontY + 2.5 * frontScale * u
    );
    ctx.fillStyle = 'rgba(5, 6, 9, 0.72)';
    ctx.fill();

    // 2) The side of the key, from the cap's far edge down to the road
    pianoKeyPath(ctx, backCx, backHalfW, capTopY, baseCx, baseHalfW, frontY);
    ctx.fillStyle = pal.frontWall;
    ctx.fill();
    ctx.strokeStyle = '#07090C';
    ctx.lineWidth = outlineW;
    ctx.stroke();

    // 3) Top cap face
    pianoKeyPath(ctx, backCx, backHalfW, capTopY, frontCx, frontHalfW, capBotY);
    ctx.fillStyle = pal.base;
    ctx.fill();
    ctx.strokeStyle = '#07090C';
    ctx.lineWidth = outlineW;
    ctx.stroke();

    // 4) The instrument's finish on the cap. Colour, size and outline never change.
    drawNoteFace(ctx, {
      backCx,
      frontCx,
      backHalfW,
      frontHalfW,
      topY: capTopY,
      height: capBotY - capTopY,
    });
  }
}
