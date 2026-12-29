/**
 * Draws the growth cells from roadGrowth.ts beside the road.
 *
 * Each cell is one stalk per side, forked by its own numbers. It appears on the
 * horizon just after it was played and then travels with the road, so what the
 * player just did comes back to meet them.
 *
 * Every stalk is planted: a soft contact patch on the ground, a flared dark
 * trunk that leaves the soil upright, and limbs that only ever reach upward.
 *
 * Mobile budget: one sprite, one filled trunk and one stroked path per stalk
 * (14 segments at most), a few small sprite buds, nothing allocated while
 * drawing, no shadowBlur or filters.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { STEM_THEMES } from './atmosphere';
import { HighwayGeometry } from './geometry';
import { RoadCell } from './roadGrowth';
import type { Ctx, Surface } from './roadSprites';

/** How far outside the road edge a stalk is rooted, in road half widths. */
const ROOT_AT = 0.4;
/** Tighter on phones, where anything farther out leaves the screen too soon. */
const ROOT_AT_COMPACT = 0.24;
/** Nothing that grows ever leans closer to the road than this. */
const KEEP_OUT = 0.1;
/** Furthest a limb may tip from upright (radians), so none ever hangs down. */
const MAX_TILT = 1.2;
/** The trunk itself stays nearly upright, or it stops reading as rooted. */
const MAX_TRUNK_TILT = 0.34;
const SIDES = [-1, 1] as const;

/** Each venue's material bends differently: iron and ivory stay straight. */
const SUPPLENESS: Record<StemId, number> = { drums: 0.15, bass: 1, guitar: 0.55, piano: 0.3, other: 1 };

export interface WildFrame {
  songTime: number;
  lookahead: number;
  alpha: number;
  /** Colour of the venue's trim, for stalks and buds. */
  trim: string;
  /** Dark body colour of the trunk (the venue's wall material). */
  bark: string;
  /** Contact patch under a trunk, painted once. */
  ground: (color: string) => Surface;
  /** 0..1 room to leave for a landmark at this beat (1 = stand aside). */
  crowded: (beatTime: number, depth: number) => number;
  /** How much of the first road level is built at a depth, 0..1. */
  built: (depth: number) => number;
  dot: (color: string) => Surface;
  farDepth: number;
  endDepth: number;
}

export class RoadWild {
  private tips = new Float32Array(16);
  private tipBud = new Uint8Array(8);
  private tipCount = 0;
  /** Highest tip of the last stalk drawn on each side, for the canopy. */
  private crown = new Float32Array(4);

  draw(
    ctx: Ctx,
    g: HighwayGeometry,
    stem: StemId,
    trail: readonly RoadCell[],
    locked: number,
    f: WildFrame
  ): void {
    if (trail.length === 0) return;
    const q = g.perspectiveRatio;
    const accent = STEM_THEMES[stem].accent;
    const supple = SUPPLENESS[stem];
    const rootAt = g.isCompact ? ROOT_AT_COMPACT : ROOT_AT;
    let joinNext = false;
    ctx.lineCap = 'round';
    // Newest first: the newest cell is the farthest away.
    for (let i = trail.length - 1; i >= 0; i--) {
      const cell = trail[i];
      // On the beat: one stalk to a beat, with the bar line left to the landmark.
      const rem = (cell.at + f.lookahead - f.songTime) / f.lookahead;
      const d = (1 - rem) / (1 + rem * (q - 1));
      const join = joinNext;
      joinNext = false;
      if (d < f.farDepth || d > f.endDepth) continue;
      const built = f.built(d);
      if (built <= 0) continue;
      const half = g.topHalfW + d * g.halfWDiff;
      const y = g.topY + d * g.depthSpan;
      const t = Math.max(0, Math.min(1, (d - f.farDepth) / (0.24 - f.farDepth)));
      const fade = t * t * (3 - 2 * t) * (1 - f.crowded(cell.at, d));
      if (fade <= 0.01) continue;
      // Generations trade the two venue colours, so change can be seen coming.
      const color = cell.gen % 2 === 0 ? f.trim : accent;
      let joined = false;

      for (let s = 0; s < 2; s++) {
        const side = SIDES[s];
        const vigor = s === 0 ? cell.left : cell.right;
        if (vigor < 0.08) continue;
        const length = half * 0.4 * vigor * built;
        const rootX = g.centerX + side * half * (1 + rootAt);
        const keepOut = half * (1 + KEEP_OUT);
        this.tipCount = 0;

        // 1. Where it meets the ground: without this the trunk hangs in the air.
        const patchW = half * (0.2 + 0.14 * vigor) * built;
        const patchH = patchW * 0.26;
        ctx.globalAlpha = f.alpha * fade * 0.8;
        ctx.drawImage(f.ground(color), rootX - patchW / 2, y - patchH / 2, patchW, patchH);

        // 2. Trunk: flared at the root, upright out of the soil, then leaning.
        const tilt = Math.max(
          -MAX_TRUNK_TILT,
          Math.min(MAX_TRUNK_TILT, (cell.lean * 0.3 - cell.arch * 0.5) * (0.35 + 0.65 * supple))
        );
        const topX = rootX + side * Math.sin(tilt) * length;
        const topY = y - Math.cos(tilt) * length;
        const baseHalf = Math.max(0.8, half * (0.011 + 0.012 * vigor));
        const limb = Math.max(0.8, half * (0.007 + 0.008 * vigor));
        const neck = limb * 0.5;
        const flare = baseHalf * 2.6;
        const waistY = y - length * 0.24;
        ctx.beginPath();
        ctx.moveTo(rootX - flare, y + patchH * 0.08);
        ctx.quadraticCurveTo(rootX - baseHalf, y - length * 0.03, rootX - baseHalf * 0.85, waistY);
        ctx.quadraticCurveTo(rootX - neck, y - length * 0.66, topX - neck, topY);
        ctx.lineTo(topX + neck, topY);
        ctx.quadraticCurveTo(rootX + neck, y - length * 0.66, rootX + baseHalf * 0.85, waistY);
        ctx.quadraticCurveTo(rootX + baseHalf, y - length * 0.03, rootX + flare, y + patchH * 0.08);
        ctx.closePath();
        ctx.fillStyle = f.bark;
        ctx.globalAlpha = f.alpha * fade * 0.96;
        ctx.fill();
        // Venue light catching it, dim at the foot so the eye stays on the road.
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(0.6, half * 0.004);
        ctx.globalAlpha = f.alpha * fade * 0.34;
        ctx.stroke();

        // 3. The limbs' colour runs down into the trunk, so the two are one plant.
        const glow = 0.4 + 0.32 * cell.order;
        ctx.lineWidth = limb;
        ctx.globalAlpha = f.alpha * fade * glow * 0.45;
        ctx.beginPath();
        ctx.moveTo(rootX, waistY);
        ctx.quadraticCurveTo(rootX, y - length * 0.66, topX, topY);
        ctx.stroke();

        // 4. Limbs, forking from the top of the trunk.
        ctx.globalAlpha = f.alpha * fade * glow;
        ctx.beginPath();
        this.fork(
          ctx,
          g.centerX,
          side,
          keepOut,
          topX,
          topY,
          tilt,
          length,
          Math.max(0, cell.depth),
          // The two sides read the automaton from different places, so they differ.
          s === 0 ? 1 : 6,
          cell,
          supple
        );
        ctx.stroke();

        // Buds: the automaton says which tips, locked stems say what colour.
        let crownX = topX;
        let crownY = topY;
        for (let k = 0; k < this.tipCount; k++) {
          const x = this.tips[k * 2];
          const ty = this.tips[k * 2 + 1];
          if (ty < crownY) {
            crownY = ty;
            crownX = x;
          }
          if (!this.tipBud[k]) continue;
          let bud = color === accent ? f.trim : accent;
          if (locked) {
            for (let n = 0; n < SPATIAL_STEM_ORDER.length; n++) {
              const at = (n + k) % SPATIAL_STEM_ORDER.length;
              if ((locked >> at) & 1) {
                bud = STEM_THEMES[SPATIAL_STEM_ORDER[at]].accent;
                break;
              }
            }
          }
          const size = half * (0.05 + 0.06 * cell.order) * built;
          ctx.globalAlpha = f.alpha * fade * 0.85;
          ctx.drawImage(f.dot(bud), x - size / 2, ty - size / 2, size, size);
        }

        // Canopy: a sagging strand back to the farther neighbour's crown.
        // It thins out before it gets close, where it would read as a stray wire.
        const strand = 1 - Math.max(0, Math.min(1, (d - 0.45) / 0.3));
        if (join && strand > 0 && this.crown[s * 2 + 1] > 0) {
          const px = this.crown[s * 2];
          const py = this.crown[s * 2 + 1];
          ctx.strokeStyle = color;
          ctx.globalAlpha = f.alpha * fade * strand * 0.3;
          ctx.lineWidth = Math.max(0.7, half * 0.007);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.quadraticCurveTo((px + crownX) / 2, Math.max(py, crownY) + half * 0.04 * (1 - cell.order), crownX, crownY);
          ctx.stroke();
        }
        this.crown[s * 2] = crownX;
        this.crown[s * 2 + 1] = crownY;
        joined = true;
      }
      joinNext = joined && cell.link;
    }
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /**
   * The limbs leaving one joint, and everything that forks from them. A depth of
   * zero makes the joint itself a tip.
   */
  private fork(
    ctx: Ctx,
    centre: number,
    side: number,
    keepOut: number,
    x: number,
    y: number,
    angle: number,
    length: number,
    depth: number,
    node: number,
    cell: RoadCell,
    supple: number
  ): void {
    if (depth === 0) {
      if (this.tipCount < 8) {
        this.tips[this.tipCount * 2] = x;
        this.tips[this.tipCount * 2 + 1] = y;
        this.tipBud[this.tipCount] = (cell.bits >> (node & 7)) & 1;
        this.tipCount += 1;
      }
      return;
    }
    const bend = cell.curl * supple * 0.55;
    const loose = 1 - cell.order;
    for (let k = 0; k < 2; k++) {
      const child = node * 2 + k;
      const alive = (cell.bits >> ((child + 3) & 7)) & 1;
      // Loose timing drops limbs; the first one always carries on.
      if (k === 1 && !alive && cell.order < 0.65) continue;
      const turn = (k === 0 ? -1 : 1) * cell.spread + (alive ? 0.5 : -0.5) * loose;
      let a = angle + bend * 0.6 + turn - cell.arch * 0.35;
      a = Math.max(-MAX_TILT, Math.min(MAX_TILT, a));
      const len = length * cell.ratio * (alive ? 1 : 1 - loose * 0.35);
      // A limb that would cross into the road turns back outward instead of
      // being clipped flat against an invisible wall.
      if (side * (x + side * Math.sin(a) * len - centre) < keepOut) a = Math.abs(a);
      const ex = x + side * Math.sin(a) * len;
      const ey = y - Math.cos(a) * len;
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(
        x + side * Math.sin(a - bend) * len * 0.55,
        y - Math.cos(a - bend) * len * 0.55,
        ex,
        ey
      );
      this.fork(ctx, centre, side, keepOut, ex, ey, a, len, depth - 1, child, cell, supple);
    }
  }
}
