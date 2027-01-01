/**
 * The air in the room: slow backlight beams, drifting haze, dust and a glow
 * behind the kit that breathes on the beat. The beams grow stronger as a run
 * builds, so the room wakes up with the player.
 *
 * Everything is drawn behind the road, so it never covers a note. Budget: a
 * few sprite blits, worked out from the clock alone (no particle state), no
 * allocation once the sprites exist, no strobing.
 */
import { Rgb, rgba } from './atmosphere';
import type { HighwayGeometry } from './geometry';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx } from './paint/canvas';
import { Mood, StageLayout, moodGain, roadHalfAt } from './stageModel';

const TAU = Math.PI * 2;
const MOTES = 22;

export interface AirFrame {
  /** Seconds of free-running animation (frozen when motion is off). */
  clock: number;
  /** 1 on the beat, decaying toward 0. */
  pulse: number;
  /** 0..1, how far the run has built the room up. */
  energy: number;
  /** 0..1, lowered while the part is muted by a miss. */
  presence: number;
  lowDetail: boolean;
}

/** Where a beam stands (in centre columns from the middle), its lean and pace. */
const BEAMS = [
  { at: -0.78, lean: -0.62, rate: 0.23, phase: 0 },
  { at: -1.35, lean: -0.18, rate: 0.17, phase: 2.1 },
  { at: 1.35, lean: 0.18, rate: 0.19, phase: 4.2 },
  { at: 0.78, lean: 0.62, rate: 0.21, phase: 1.3 },
] as const;

/** Repeatable 0..1 scatter. */
const scatter = (n: number) => {
  const v = Math.sin(n * 127.1) * 43758.5453;
  return v - Math.floor(v);
};

export class VenueAir {
  private sprites = new Map<string, AnyCanvas>();

  constructor(private createSurface: SurfaceFactory) {}

  invalidate(): void {
    this.sprites.clear();
  }

  private sprite(key: string, w: number, h: number, paint: (c: AnyCanvasCtx) => void): AnyCanvas {
    let sprite = this.sprites.get(key);
    if (!sprite) {
      sprite = this.createSurface(w, h);
      const c = get2dCtx(sprite, true);
      if (c) paint(c);
      this.sprites.set(key, sprite);
    }
    return sprite;
  }

  private glow(color: Rgb): AnyCanvas {
    return this.sprite(`glow|${color.join()}`, 128, 128, (c) => {
      const grad = c.createRadialGradient(64, 64, 0, 64, 64, 64);
      grad.addColorStop(0, rgba(color, 1));
      grad.addColorStop(0.45, rgba(color, 0.42));
      grad.addColorStop(1, rgba(color, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 128, 128);
    });
  }

  /** A shaft of light standing on its lamp (bottom), opening upward. */
  private beam(color: Rgb): AnyCanvas {
    return this.sprite(`beam|${color.join()}`, 64, 256, (c) => {
      for (const [half, alpha] of [[32, 0.34], [20, 0.36], [9, 0.45]] as const) {
        const grad = c.createLinearGradient(0, 256, 0, 0);
        grad.addColorStop(0, rgba(color, alpha));
        grad.addColorStop(0.55, rgba(color, alpha * 0.45));
        grad.addColorStop(1, rgba(color, 0));
        c.fillStyle = grad;
        c.beginPath();
        c.moveTo(30, 256);
        c.lineTo(34, 256);
        c.lineTo(32 + half, 0);
        c.lineTo(32 - half, 0);
        c.closePath();
        c.fill();
      }
    });
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, s: StageLayout, mood: Mood, frame: AirFrame): void {
    const { clock, pulse, energy, presence, lowDetail } = frame;
    const { w, h, centerX } = g;
    const u = s.unit;
    const gain = moodGain(mood);
    const lit = presence * gain;
    const prevAlpha = ctx.globalAlpha;
    const prevBlend = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    const glow = this.glow(mood.house);

    // Once the crowd is in, house light behind it so the heads stand out.
    if (energy > 0.5) {
      const across = Math.min(w * 0.6, h * 0.7);
      const high = Math.min(h * 0.24, 200);
      ctx.globalAlpha = (energy - 0.5) * (0.5 + 0.1 * pulse) * lit;
      ctx.drawImage(glow, -across / 2, h - high / 2, across, high);
      ctx.drawImage(glow, w - across / 2, h - high / 2, across, high);
    }

    // The glow behind the kit.
    const halo = s.column * (2.1 + 0.25 * energy);
    ctx.globalAlpha = (0.08 + 0.08 * pulse + 0.05 * energy) * lit;
    ctx.drawImage(glow, centerX - halo / 2, s.kitBase - halo * 0.32, halo, halo * 0.62);

    // Haze rolling slowly along the foot of the back wall.
    const banks = lowDetail ? 1 : 3;
    const wide = w * 0.75;
    const tall = Math.max(40, h * 0.17);
    for (let i = 0; i < banks; i++) {
      const x = w * (0.2 + 0.3 * i) + Math.sin(clock * (0.11 + i * 0.037) + i * 2.4) * w * 0.14;
      ctx.globalAlpha = (0.08 + 0.03 * energy) * lit;
      ctx.drawImage(glow, x - wide / 2, s.stageY - tall * (0.62 + 0.08 * i), wide, tall);
    }

    if (!lowDetail) {
      // Backlight beams from behind the band.
      const beam = this.beam(mood.house);
      const length = s.stageY * 1.05;
      const width = Math.max(46, 120 * u) * (1 + 0.25 * energy);
      ctx.globalAlpha = (0.12 + 0.18 * energy + 0.04 * pulse) * lit;
      for (const b of BEAMS) {
        const x = centerX + b.at * Math.min(s.column, w * 0.3);
        ctx.save();
        ctx.translate(x, s.stageY);
        ctx.rotate(b.lean + Math.sin(clock * b.rate + b.phase) * 0.17);
        ctx.drawImage(beam, -width / 2, -length, width, length);
        ctx.restore();
      }

      // Dust turning in the light, beside the road and always below its lamps.
      const span = Math.max(1, s.stageY - s.trussY);
      const size = Math.max(3, 6 * u);
      for (let i = 0; i < MOTES; i++) {
        const rise = (scatter(i) + clock * (0.012 + 0.014 * scatter(i + 40))) % 1;
        const y = s.stageY - rise * span;
        const room = centerX - roadHalfAt(g, y) - size * 2;
        if (room <= 0) continue;
        const side = i % 2 ? 1 : -1;
        const sway = Math.sin(clock * 0.4 + i * TAU * 0.13) * 9 * u;
        const x = centerX + side * (centerX - scatter(i + 80) * room) + sway;
        // Fades in and out, so none pops as it wraps round.
        ctx.globalAlpha = Math.sin(rise * Math.PI) * (0.3 + 0.25 * energy) * lit;
        ctx.drawImage(glow, x - size / 2, y - size / 2, size, size);
      }
    }

    ctx.globalCompositeOperation = prevBlend;
    ctx.globalAlpha = prevAlpha;
  }
}
