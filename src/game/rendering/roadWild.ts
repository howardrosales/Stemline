/**
 * Draws the growth cells from roadGrowth.ts beside the road.
 *
 * Each cell is one stalk per side, forked by its own numbers. It appears on the
 * horizon just after it was played and then travels with the road, so what the
 * player just did comes back to meet them.
 *
 * Mobile budget: one stroked path per stalk (15 segments at most), a few small
 * sprite buds, nothing allocated while drawing, no shadowBlur or filters.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { STEM_THEMES } from './atmosphere';
import { HighwayGeometry } from './geometry';
import { RoadCell } from './roadGrowth';
import type { Ctx, Surface } from './roadSprites';

/** How far outside the road edge a stalk is rooted, in road half widths. */
const ROOT_AT = 0.4;
/** Nothing that grows ever leans closer to the road than this. */
const KEEP_OUT = 0.1;
const SIDES = [-1, 1] as const;

/** Each venue's material bends differently: iron and ivory stay straight. */
const SUPPLENESS: Record<StemId, number> = { drums: 0.15, bass: 1, guitar: 0.55, piano: 0.3, other: 1 };

export interface WildFrame {
  songTime: number;
  lookahead: number;
  beatSec: number;
  alpha: number;
  /** Colour of the venue's trim, for stalks and buds. */
  trim: string;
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
    let joinNext = false;
    ctx.lineCap = 'round';
    // Newest first: the newest cell is the farthest away.
    for (let i = trail.length - 1; i >= 0; i--) {
      const cell = trail[i];
      // Half a beat off the posts, so the two never stand on the same spot.
      const rem = (cell.at + f.beatSec * 0.5 + f.lookahead - f.songTime) / f.lookahead;
      const d = (1 - rem) / (1 + rem * (q - 1));
      const join = joinNext;
      joinNext = false;
      if (d < f.farDepth || d > f.endDepth) continue;
      const built = f.built(d);
      if (built <= 0) continue;
      const half = g.topHalfW + d * g.halfWDiff;
      const y = g.topY + d * g.depthSpan;
      const t = Math.max(0, Math.min(1, (d - f.farDepth) / (0.24 - f.farDepth)));
      const fade = t * t * (3 - 2 * t);
      // Generations trade the two venue colours, so change can be seen coming.
      const color = cell.gen % 2 === 0 ? f.trim : accent;
      let joined = false;

      for (let s = 0; s < 2; s++) {
        const side = SIDES[s];
        const vigor = s === 0 ? cell.left : cell.right;
        if (vigor < 0.08) continue;
        const length = half * 0.4 * vigor * built;
        this.tipCount = 0;
        ctx.strokeStyle = color;
        ctx.globalAlpha = f.alpha * fade * (0.45 + 0.4 * cell.order);
        ctx.lineWidth = Math.max(0.8, half * (0.008 + 0.01 * vigor));
        ctx.beginPath();
        this.stalk(
          ctx,
          g.centerX,
          side,
          half * (1 + KEEP_OUT),
          g.centerX + side * half * (1 + ROOT_AT),
          y,
          cell.lean * 0.3 - cell.arch * 0.5,
          length,
          cell.depth,
          // The two sides read the automaton from different places, so they differ.
          s === 0 ? 1 : 6,
          cell,
          supple
        );
        ctx.stroke();
        // A second, heavier pass over the first segment gives it a trunk.
        ctx.lineWidth *= 1.9;
        ctx.beginPath();
        this.stalk(
          ctx,
          g.centerX,
          side,
          half * (1 + KEEP_OUT),
          g.centerX + side * half * (1 + ROOT_AT),
          y,
          cell.lean * 0.3 - cell.arch * 0.5,
          length,
          -1,
          1,
          cell,
          supple
        );
        ctx.stroke();

        // Buds: the automaton says which tips, locked stems say what colour.
        let topX = 0;
        let topY = Infinity;
        for (let k = 0; k < this.tipCount; k++) {
          const x = this.tips[k * 2];
          const ty = this.tips[k * 2 + 1];
          if (ty < topY) {
            topY = ty;
            topX = x;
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
          ctx.globalAlpha = f.alpha * fade * strand * 0.45;
          ctx.lineWidth = Math.max(0.7, half * 0.007);
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.quadraticCurveTo((px + topX) / 2, Math.max(py, topY) + half * 0.04 * (1 - cell.order), topX, topY);
          ctx.stroke();
        }
        this.crown[s * 2] = topX;
        this.crown[s * 2 + 1] = topY;
        joined = true;
      }
      joinNext = joined && cell.link;
    }
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  /**
   * One segment and everything that forks from it. Angles are measured from
   * upright, positive leaning away from the road.
   */
  private stalk(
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
    const bend = cell.curl * supple * 0.55;
    let ex = x + side * Math.sin(angle) * length;
    if (side * (ex - centre) < keepOut) ex = centre + side * keepOut;
    const ey = y - Math.cos(angle) * length;
    const mx = x + side * Math.sin(angle - bend) * length * 0.55;
    const my = y - Math.cos(angle - bend) * length * 0.55;
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(side * (mx - centre) < keepOut ? centre + side * keepOut : mx, my, ex, ey);

    const bit = (cell.bits >> (node & 7)) & 1;
    if (depth < 0) return;
    if (depth === 0) {
      if (this.tipCount < 8) {
        this.tips[this.tipCount * 2] = ex;
        this.tips[this.tipCount * 2 + 1] = ey;
        this.tipBud[this.tipCount] = bit;
        this.tipCount += 1;
      }
      return;
    }
    const loose = 1 - cell.order;
    for (let k = 0; k < 2; k++) {
      const child = node * 2 + k;
      const alive = (cell.bits >> ((child + 3) & 7)) & 1;
      // Loose timing drops limbs; the first one always carries on.
      if (k === 1 && !alive && cell.order < 0.65) continue;
      const turn = (k === 0 ? -1 : 1) * cell.spread + (alive ? 0.5 : -0.5) * loose;
      this.stalk(
        ctx,
        centre,
        side,
        keepOut,
        ex,
        ey,
        angle + bend * 0.6 + turn - cell.arch * 0.35,
        length * cell.ratio * (alive ? 1 : 1 - loose * 0.35),
        depth - 1,
        child,
        cell,
        supple
      );
    }
  }
}
