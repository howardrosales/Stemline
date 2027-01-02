/**
 * The guitar's movement: four strings either side of the road, following its
 * perspective. A note plucks the string of its lane, a chord strums across them,
 * and a sustain keeps its string ringing. Thin vibrating lines, so it can never
 * be mistaken for the drums' flashes and shockwaves.
 */
import { STEM_THEMES, rgba } from '../atmosphere';
import type { HighwayGeometry } from '../geometry';
import type { AnyCanvas, AnyCanvasCtx } from './canvas';
import { KERB_OUT } from './edge';

const STRINGS = 4;
const SEGMENTS = 20;
/** Seconds between neighbouring strings of a strummed chord. */
const STRUM_STEP = 0.024;
export const PLUCK_LIFE = 0.75;

/** What is ringing this frame. Reused, never reallocated. */
export class Plucks {
  /** 0..1 per string: left side 0-3, right side 4-7. */
  readonly ring = new Float32Array(STRINGS * 2);
  /** Seconds since that string was picked. */
  readonly age = new Float32Array(STRINGS * 2);

  reset(): void {
    this.ring.fill(0);
    this.age.fill(PLUCK_LIFE);
  }

  /** One note or chord; `down` is the direction of the strum. */
  add(mask: number, age: number, power: number, down: boolean): void {
    let order = 0;
    for (let n = 0; n < STRINGS; n++) {
      const lane = down ? n : STRINGS - 1 - n;
      if (!(mask & (1 << lane))) continue;
      const since = age - order++ * STRUM_STEP;
      if (since < 0) continue;
      const ring = power * Math.exp(-since / 0.22);
      for (let side = 0; side < 2; side++) {
        // The side of the thumb that played it rings loudest.
        const near = (lane < 2) === (side === 0) ? 1 : 0.6;
        const k = side * STRINGS + lane;
        if (ring * near > this.ring[k]) {
          this.ring[k] = ring * near;
          this.age[k] = since;
        }
      }
    }
  }
}

export interface StringsFrame {
  plucks: Plucks;
  /** Lanes held down: those strings keep ringing. */
  held: number;
  songTime: number;
  weight: number;
  lowDetail: boolean;
}

export class GuitarStrings {
  private fade: CanvasGradient | null = null;
  private fadeKey = '';

  invalidate(): void {
    this.fadeKey = '';
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, f: StringsFrame, glow: AnyCanvas): void {
    const s = Math.max(0.65, g.unitScale);
    // Phones have their open air above the road; wide screens beside it.
    const y0 = g.isCompact ? g.topY - g.h * 0.2 : g.topY - 16;
    const y1 = g.bottomY;
    const top = g.topHalfW * KERB_OUT + (g.isCompact ? 20 : 44 * s);
    const topGap = g.isCompact ? 17 : 30 * s;
    const bottom = (g.isCompact ? g.judgeHalfW : g.bottomHalfW) * KERB_OUT + (g.isCompact ? 14 : 30 * s);
    const bottomGap = g.isCompact ? 30 : 56 * s;
    const swing = (g.isCompact ? 10 : 15) * s;
    const line = this.fadeFor(ctx, y0, y1);
    // Warm steel with a faint amber halo: lit strings, not gold bars.
    const { glow: color, line: steel } = STEM_THEMES.guitar;
    const wide = rgba(color, 1);
    const core = rgba(steel, 1);
    const t = f.songTime;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let side = 0; side < 2; side++) {
      const dir = side ? 1 : -1;
      for (let lane = 0; lane < STRINGS; lane++) {
        const k = side * STRINGS + lane;
        const x0 = g.centerX + dir * (top + lane * topGap);
        const x1 = g.centerX + dir * (bottom + lane * bottomGap);
        const held = (f.held >> lane) & 1 ? 0.6 : 0;
        const ring = Math.min(1, Math.max(f.plucks.ring[k], held));
        const age = held > f.plucks.ring[k] ? t : f.plucks.age[k];
        const wave = Math.sin(age * 77);
        const over = 0.45 * Math.sin(age * 119);

        /** One pass along the string; `bend` displaces it like a standing wave. */
        const trace = (bend: number, harmonic: number) => {
          ctx.beginPath();
          for (let i = 0; i <= SEGMENTS; i++) {
            const u = i / SEGMENTS;
            const off = bend * Math.sin(Math.PI * u) + harmonic * Math.sin(Math.PI * 3 * u);
            const x = x0 + (x1 - x0) * u + off;
            const y = y0 + (y1 - y0) * u;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        };

        // At rest the strings are barely there, waiting to be played.
        ctx.strokeStyle = line;
        ctx.lineWidth = 1 + lane * 0.15;
        ctx.globalAlpha = Math.min(1, f.weight * 0.2);
        if (ring < 0.03) {
          trace(0, 0);
          continue;
        }
        const reach = swing * ring;
        if (!f.lowDetail) {
          // The blur either side of a string that is really moving.
          ctx.globalAlpha = Math.min(1, f.weight * ring * 0.45);
          trace(reach, 0);
          trace(-reach, 0);
        }
        ctx.strokeStyle = wide;
        ctx.lineWidth = 11 * s;
        ctx.globalAlpha = Math.min(1, f.weight * ring * 0.18);
        trace(reach * wave, reach * over);
        ctx.strokeStyle = core;
        ctx.lineWidth = Math.max(1.2, 1.9 * s);
        ctx.globalAlpha = Math.min(1, f.weight * (0.1 + 0.55 * ring));
        trace(reach * wave, reach * over);

        // The pick, or light running up a held string.
        const pick = held ? 0 : ring * Math.exp(-f.plucks.age[k] / 0.08);
        const u = held ? 0.75 - ((t * 0.9 + lane * 0.23) % 0.75) : g.isCompact ? 0.24 : 0.5;
        const size = (held ? 30 : 64) * s;
        const light = held ? 0.5 : pick * 0.7;
        if (light > 0.02) {
          ctx.globalAlpha = Math.min(1, f.weight * light);
          ctx.drawImage(glow, x0 + (x1 - x0) * u - size / 2, y0 + (y1 - y0) * u - size / 2, size, size);
        }
      }
    }
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
  }

  /** The string colour, dissolving toward the far end. Built once per size. */
  private fadeFor(ctx: AnyCanvasCtx, y0: number, y1: number): CanvasGradient {
    const key = `${y0}|${y1}`;
    if (!this.fade || this.fadeKey !== key) {
      const grad = ctx.createLinearGradient(0, y0, 0, y1);
      const { line } = STEM_THEMES.guitar;
      grad.addColorStop(0, rgba(line, 0));
      grad.addColorStop(0.28, rgba(line, 0.9));
      grad.addColorStop(1, rgba(line, 0.7));
      this.fade = grad;
      this.fadeKey = key;
    }
    return this.fade;
  }
}
