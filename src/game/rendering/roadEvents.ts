/**
 * Set pieces for the road's big moments, and the shuffled deck that picks them.
 *
 *   overpass  a bridge with a road sign sweeps over the highway
 *   skyburst  the venue's own sky answers: sparks, depth rings, fireworks,
 *             falling stars or an aurora surge
 *   lightrun  a wave of light races down both edges toward the player
 *
 * Everything is a pure function of the event's age and seed: no particle state,
 * nothing allocated per particle, and it is all painted under the notes.
 */
import { StemId } from '../types';
import { STEM_THEMES, rgba } from './atmosphere';
import { HighwayGeometry } from './geometry';
import { seededRandom } from './roadStyle';
import type { Ctx, Surface } from './roadSprites';

export const SPECTACLES = ['overpass', 'skyburst', 'lightrun'] as const;
export type SpectacleKind = (typeof SPECTACLES)[number];

export const SPECTACLE_SEC: Record<SpectacleKind, number> = {
  overpass: 1.7,
  skyburst: 1.9,
  lightrun: 1.3,
};

/**
 * A shuffle bag: unpredictable order, every set piece before any repeats,
 * never the same one twice in a row, and the same order for the same seed.
 */
export class SpectacleDeck {
  private bag: SpectacleKind[] = [];
  private last: SpectacleKind | null = null;
  private rand: () => number;

  constructor(seed: number) {
    this.rand = seededRandom(seed);
  }

  next(): { kind: SpectacleKind; seed: number } {
    if (this.bag.length === 0) {
      this.bag = [...SPECTACLES];
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.rand() * (i + 1));
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
      // The next card is drawn from the end.
      if (this.bag[this.bag.length - 1] === this.last) this.bag.unshift(this.bag.pop()!);
    }
    const kind = this.bag.pop()!;
    this.last = kind;
    return { kind, seed: Math.floor(this.rand() * 0xffffffff) };
  }
}

/**
 * A road gantry coming toward you: two pillars, a lamp beam and a sign naming
 * the moment. It lifts away in the far half of the road, so it is never drawn
 * across the hit zone however tall or wide the screen is.
 */
export function drawOverpass(
  ctx: Ctx,
  g: HighwayGeometry,
  stem: StemId,
  progress: number,
  label: string,
  lamp: Surface,
  alpha: number
): void {
  const th = STEM_THEMES[stem];
  const depth = 0.07 + Math.pow(progress, 1.5) * 0.55;
  const half = g.topHalfW + depth * g.halfWDiff;
  const base = g.topY + depth * g.depthSpan;
  // Climbs faster than perspective alone near the end, like passing underneath.
  const top = base - half * (0.92 + progress * progress * 0.5);
  const beam = half * 0.14;
  const outer = half * 1.34;
  const fade = Math.min(1, progress * 5) * Math.min(1, (1 - progress) * 3);
  if (fade <= 0.01) return;

  ctx.globalAlpha = alpha * fade * 0.92;
  ctx.fillStyle = '#0B0A10';
  for (const side of [-1, 1]) {
    const x = g.centerX + side * outer - half * 0.045;
    ctx.fillRect(x, top, half * 0.09, base - top);
  }
  ctx.fillRect(g.centerX - outer, top, outer * 2, beam);
  ctx.fillStyle = rgba(th.rail, 0.9);
  ctx.fillRect(g.centerX - outer, top + beam, outer * 2, Math.max(1, half * 0.012));

  const size = half * 0.2;
  for (let i = -3; i <= 3; i++) {
    ctx.drawImage(lamp, g.centerX + i * half * 0.36 - size / 2, top + beam - size / 2, size, size);
  }

  const signW = half * 0.92;
  const signH = half * 0.21;
  const signY = top - signH * 0.72;
  ctx.fillStyle = '#10141B';
  ctx.fillRect(g.centerX - signW / 2, signY, signW, signH);
  ctx.strokeStyle = rgba(th.rail, 1);
  ctx.lineWidth = Math.max(1, half * 0.012);
  ctx.strokeRect(g.centerX - signW / 2, signY, signW, signH);
  const font = Math.round(signH * 0.5);
  if (font >= 6) {
    ctx.font = `600 ${font}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.fillStyle = '#F4F2ED';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, g.centerX, signY + signH * 0.54, signW * 0.9);
    ctx.textAlign = 'start';
    ctx.textBaseline = 'alphabetic';
  }
}

/**
 * A spot in the open air. Portrait phones have a tall sky above the highway;
 * wide screens keep their room in the two flanks.
 */
function airPoint(g: HighwayGeometry, side: number, a: number, b: number): [number, number] {
  if (g.topY > g.h * 0.25) {
    const x = g.centerX + side * g.w * (0.06 + 0.38 * a);
    return [x, g.h * 0.17 + b * Math.max(20, g.topY - g.h * 0.2)];
  }
  const y = g.h * (0.16 + 0.36 * b);
  const edge = g.topHalfW + Math.max(0, (y - g.topY) / g.depthSpan) * g.halfWDiff;
  const room = Math.max(20, g.w / 2 - edge);
  return [g.centerX + side * (edge + room * (0.18 + 0.64 * a)), y];
}

export function drawSkyburst(
  ctx: Ctx,
  g: HighwayGeometry,
  stem: StemId,
  age: number,
  seed: number,
  dot: Surface,
  glow: Surface,
  alpha: number
): void {
  const th = STEM_THEMES[stem];
  const rand = seededRandom(seed);
  const u = Math.max(0.65, Math.min(1.25, Math.min(g.w, g.h) / 600));
  const put = (sprite: Surface, x: number, y: number, w: number, h: number, a: number) => {
    if (a <= 0.01) return;
    ctx.globalAlpha = Math.min(1, a) * alpha;
    ctx.drawImage(sprite, x - w / 2, y - h / 2, w, h);
  };
  const first = rand() < 0.5 ? -1 : 1;

  for (let burst = 0; burst < 4; burst++) {
    const side = burst % 2 === 0 ? first : -first;
    const [x, y] = airPoint(g, side, rand(), rand());
    const t = age - burst * (0.14 + rand() * 0.14);
    const turn = rand() * Math.PI * 2;
    const life = t / 1.25;
    const live = t > 0 && life < 1;
    const fade = 1 - life * life;

    if (stem === 'guitar') {
      // Fireworks over the strip.
      if (!live) continue;
      const r = 92 * u * (1 - Math.exp(-t * 4.5));
      for (let i = 0; i < 18; i++) {
        const a = turn + (i / 18) * Math.PI * 2;
        for (let tail = 0; tail < 3; tail++) {
          const rr = r * (1 - tail * 0.13);
          const size = (13 - tail * 3) * u;
          put(dot, x + Math.cos(a) * rr, y + Math.sin(a) * rr + 40 * u * t * t, size, size, fade / (tail + 1));
        }
      }
    } else if (stem === 'drums') {
      // The foundry erupts: heavy sparks thrown up and falling back.
      for (let i = 0; i < 16; i++) {
        const vx = (rand() - 0.5) * 190 * u;
        const vy = (110 + rand() * 190) * u;
        if (!live) continue;
        const px = x + vx * t;
        const py = y + 70 * u - vy * t + 210 * u * t * t;
        const size = (6 + rand() * 9) * u;
        put(dot, px, py, size, size * 1.5, fade);
      }
      if (live) put(glow, x, y + 70 * u, 190 * u, 120 * u, 0.8 * (1 - life));
    } else if (stem === 'bass') {
      // Depth charges: pressure rings and the bubbles they shake loose.
      for (let i = 0; i < 10; i++) {
        const bx = (rand() - 0.5) * 110 * u;
        const speed = (50 + rand() * 90) * u;
        if (live) put(dot, x + bx + Math.sin(t * 6 + i) * 5 * u, y - speed * t, 9 * u, 9 * u, fade);
      }
      if (!live) continue;
      ctx.strokeStyle = th.accent;
      for (let ring = 0; ring < 2; ring++) {
        const p = life * 1.3 - ring * 0.25;
        if (p <= 0 || p >= 1) continue;
        ctx.globalAlpha = (1 - p) * 0.7 * alpha;
        ctx.lineWidth = (7 * (1 - p) + 1) * u;
        ctx.beginPath();
        ctx.ellipse(x, y, 130 * u * p, 80 * u * p, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      put(glow, x, y, 150 * u, 100 * u, 0.6 * (1 - life));
    } else if (stem === 'piano') {
      // Falling stars with long soft tails.
      for (let i = 0; i < 4; i++) {
        const sx = x + (rand() - 0.5) * 170 * u;
        const sy = y - 60 * u + rand() * 60 * u;
        const tt = t - rand() * 0.3;
        if (tt <= 0 || tt >= 1) continue;
        for (let tail = 0; tail < 9; tail++) {
          const back = tt - tail * 0.022;
          if (back < 0) break;
          const size = (14 - tail) * u;
          put(dot, sx - side * back * 150 * u, sy + back * 170 * u, size, size, (1 - tt) * (1 - tail / 9));
        }
      }
    } else {
      // Aurora surge with a few meteors through it.
      const rise = live ? Math.sin(life * Math.PI) : 0;
      put(glow, x + Math.sin(t * 2 + turn) * 24 * u, y + 20 * u, 90 * u, 300 * u, rise * 0.85);
      for (let i = 0; i < 2; i++) {
        const sx = x + (rand() - 0.5) * 140 * u;
        if (!live) continue;
        for (let tail = 0; tail < 7; tail++) {
          const back = life - tail * 0.025;
          if (back < 0) break;
          put(dot, sx + back * 120 * u, y - 70 * u + back * 150 * u, (12 - tail) * u, (12 - tail) * u, fade * (1 - tail / 7));
        }
      }
    }
  }
}
