/**
 * The moving part of a run's scene: weather, and light that follows the song.
 *
 * Same budget as the venues: a few dozen sprite blits and short strokes, nothing
 * allocated per frame, no shadowBlur or filters, nothing strobes. Everything sits
 * behind the road or stays faint so the lanes and notes stay the clearest thing on screen.
 */
import { HighwayGeometry } from './geometry';
import { rgba } from './atmosphere';
import { PALETTES, Rgb, SceneChapter, StemScene } from './sceneMood';
import type { StemId } from '../types';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const TAU = Math.PI * 2;
const DROPS = 44;
const FADE_SEC = 2.2;
const SNOW: Rgb = [230, 240, 255];

export interface SceneFrame {
  songTime: number;
  /** Ever-running seconds, frozen only when venue motion is off. */
  clock: number;
  /** 1 on the beat, decaying toward 0. */
  pulse: number;
  motion: boolean;
  /** Dims with misses, like the rest of the venue. */
  presence: number;
}

export class SceneLights {
  private sprites = new Map<string, Surface>();
  private seeds = new Float32Array(DROPS * 3);
  /** Palette colours are constants, so their sprites are found by identity. */
  private byColor = new WeakMap<Rgb, Surface>();
  /** Set when the device cannot hold frame rate: thins the weather. */
  lowDetail = false;

  constructor(private createSurface: (w: number, h: number) => Surface) {
    let s = 7331;
    for (let i = 0; i < this.seeds.length; i++) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      this.seeds[i] = s / 4294967296;
    }
  }

  /** Drops the cached sprites (the GPU can discard them). */
  invalidate(): void {
    this.sprites.clear();
    this.byColor = new WeakMap();
  }

  private dot(color: Rgb): Surface {
    const known = this.byColor.get(color);
    if (known) return known;
    const key = color.join(',');
    let sprite = this.sprites.get(key);
    if (sprite) {
      this.byColor.set(color, sprite);
      return sprite;
    }
    sprite = this.createSurface(64, 64);
    const c = sprite.getContext('2d') as Ctx | null;
    if (c) {
      const grad = c.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, rgba(color, 1));
      grad.addColorStop(0.4, rgba(color, 0.4));
      grad.addColorStop(1, rgba(color, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 64, 64);
    }
    this.sprites.set(key, sprite);
    this.byColor.set(color, sprite);
    return sprite;
  }

  draw(
    ctx: Ctx,
    g: HighwayGeometry,
    stem: StemId,
    scene: StemScene,
    chapters: readonly SceneChapter[],
    frame: SceneFrame
  ): void {
    const palette = PALETTES[stem][scene.palette] ?? PALETTES[stem][0];
    // The opening look is there from the first frame, lead-in included.
    let index = chapters.length > 0 ? 0 : -1;
    while (index + 1 < chapters.length && chapters[index + 1].start <= frame.songTime) index++;

    ctx.save();
    // The light show is painted before the road, so the deck itself keeps it off
    // the lanes. Never cut a road-shaped hole in it: the far deck is see-through,
    // and any edge of that hole shows as a second, narrower road.
    const horizon = g.topY + g.depthSpan * 0.06;

    const current = chapters[index];
    if (current) {
      const into = frame.motion && index > 0 ? Math.min(1, (frame.songTime - current.start) / FADE_SEC) : 1;
      const previous = chapters[index - 1];
      if (previous && into < 1) this.show(ctx, g, previous, palette.lights, horizon, frame, 1 - into);
      this.show(ctx, g, current, palette.lights, horizon, frame, Math.max(0, into));
    }
    ctx.restore();

    if (frame.motion) this.weather(ctx, g, scene, palette.lights[1], horizon, frame);
    ctx.globalAlpha = 1;
  }

  private show(
    ctx: Ctx,
    g: HighwayGeometry,
    chapter: SceneChapter,
    lights: readonly [Rgb, Rgb],
    horizon: number,
    frame: SceneFrame,
    mix: number
  ): void {
    const color = lights[chapter.light];
    const power = chapter.power * mix * frame.presence;
    if (power <= 0.01) return;
    const { w, h, centerX } = g;
    const t = frame.motion ? frame.clock : 0;
    const span = Math.max(w, h);

    // Every part washes the horizon in its own colour.
    const wash = span * (0.55 + 0.45 * chapter.power);
    ctx.globalAlpha = power * (0.3 + 0.08 * frame.pulse);
    ctx.drawImage(this.dot(color), centerX - wash, horizon - wash * 0.5, wash * 2, wash);

    if (chapter.show === 'beams') {
      // Two slow searchlights per side, crossing.
      ctx.fillStyle = rgba(color, 1);
      ctx.globalAlpha = power * (0.1 + 0.04 * frame.pulse);
      for (let i = 0; i < 4; i++) {
        const side = i % 2 ? 1 : -1;
        const x = centerX + side * w * (0.3 + 0.18 * (i >> 1));
        const lean = -side * 0.35 + Math.sin(t * 0.5 + i * 1.7) * 0.3;
        const length = horizon * 1.15;
        const tipX = x + Math.sin(lean) * length;
        ctx.beginPath();
        ctx.moveTo(x - 3, horizon);
        ctx.lineTo(tipX - length * 0.08, horizon - length);
        ctx.lineTo(tipX + length * 0.08, horizon - length);
        ctx.lineTo(x + 3, horizon);
        ctx.closePath();
        ctx.fill();
      }
    } else if (chapter.show === 'rays') {
      ctx.fillStyle = rgba(color, 1);
      ctx.globalAlpha = power * 0.07;
      const turn = t * 0.04;
      for (let i = 0; i < 9; i++) {
        const a = Math.PI + ((i + 0.5) / 9) * Math.PI + Math.sin(turn + i) * 0.08;
        ctx.beginPath();
        ctx.moveTo(centerX, horizon);
        ctx.lineTo(centerX + Math.cos(a - 0.05) * span, horizon + Math.sin(a - 0.05) * span);
        ctx.lineTo(centerX + Math.cos(a + 0.05) * span, horizon + Math.sin(a + 0.05) * span);
        ctx.closePath();
        ctx.fill();
      }
    } else if (chapter.show === 'rings') {
      ctx.strokeStyle = rgba(color, 1);
      ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) {
        const p = (t * 0.16 + i / 4) % 1;
        ctx.globalAlpha = power * 0.4 * Math.sin(p * Math.PI);
        ctx.beginPath();
        ctx.arc(centerX, horizon, 20 + p * span * 0.6, Math.PI, TAU);
        ctx.stroke();
      }
    } else if (chapter.show === 'orbs') {
      const sprite = this.dot(color);
      for (let i = 0; i < 8; i++) {
        const rise = (this.seeds[i * 3] + t * 0.025 * (0.6 + this.seeds[i * 3 + 1])) % 1;
        const x = this.seeds[i * 3 + 2] * w + Math.sin(t * 0.5 + i) * 18;
        const size = 14 + this.seeds[i * 3 + 1] * 26;
        ctx.globalAlpha = power * 0.6 * Math.sin(rise * Math.PI);
        ctx.drawImage(sprite, x - size / 2, horizon * (1.05 - rise) - size / 2, size, size);
      }
    } else if (chapter.show === 'sparks') {
      // Soft fountains from both flanks.
      const sprite = this.dot(color);
      for (let i = 0; i < 28; i++) {
        const side = i % 2 ? 1 : -1;
        const p = (this.seeds[i * 3] + t * 0.45) % 1;
        const reach = this.seeds[i * 3 + 1];
        const x = centerX + side * (w * 0.34 - p * (reach - 0.4) * w * 0.22);
        const y = horizon - (p * 1.9 - p * p * 1.5) * horizon * (0.45 + 0.5 * this.seeds[i * 3 + 2]);
        const size = 5 + 7 * (1 - p);
        ctx.globalAlpha = power * 0.85 * (1 - p);
        ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
      }
    }
  }

  private weather(
    ctx: Ctx,
    g: HighwayGeometry,
    scene: StemScene,
    color: Rgb,
    horizon: number,
    frame: SceneFrame
  ): void {
    const { w, h } = g;
    const t = frame.clock;
    const s = this.seeds;
    const dim = frame.presence;
    switch (scene.weather) {
      case 'rain': {
        ctx.strokeStyle = 'rgba(200,220,255,1)';
        ctx.lineWidth = 1;
        ctx.globalAlpha = 0.17 * dim;
        ctx.beginPath();
        for (let i = 0; i < (this.lowDetail ? DROPS / 2 : DROPS); i++) {
          const fall = (s[i * 3] + t * (0.75 + s[i * 3 + 1] * 0.45)) % 1;
          const x = s[i * 3 + 2] * (w + 80) - fall * 70;
          const y = fall * h;
          ctx.moveTo(x, y);
          ctx.lineTo(x - 4, y + 16 + s[i * 3 + 1] * 12);
        }
        ctx.stroke();
        break;
      }
      case 'snow':
      case 'bubbles':
      case 'rising': {
        const up = scene.weather !== 'snow';
        const sprite = this.dot(scene.weather === 'snow' ? SNOW : color);
        for (let i = 0; i < (this.lowDetail ? 16 : DROPS - 12); i++) {
          const travel = (s[i * 3] + t * (0.035 + s[i * 3 + 1] * 0.05)) % 1;
          const x = s[i * 3 + 2] * w + Math.sin(t * 0.8 + i * 2.1) * 16;
          const y = (up ? 1 - travel : travel) * h;
          const size = 3 + s[i * 3 + 1] * (scene.weather === 'bubbles' ? 11 : 6);
          ctx.globalAlpha = 0.45 * Math.sin(travel * Math.PI) * dim;
          ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
        }
        break;
      }
      case 'fireflies': {
        const sprite = this.dot(color);
        for (let i = 0; i < 22; i++) {
          const x = s[i * 3] * w + Math.sin(t * 0.4 * (0.5 + s[i * 3 + 1]) + i) * 34;
          const y = h * (0.12 + s[i * 3 + 2] * 0.78) + Math.cos(t * 0.33 + i * 1.3) * 26;
          const blink = Math.max(0, Math.sin(t * (0.7 + s[i * 3 + 1]) + i * 2.7));
          ctx.globalAlpha = 0.6 * blink * dim;
          ctx.drawImage(sprite, x - 6, y - 6, 12, 12);
        }
        break;
      }
      case 'meteors': {
        ctx.strokeStyle = rgba([255, 250, 235], 1);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.5;
        for (let i = 0; i < 3; i++) {
          // Mostly waiting; each one crosses in under a second.
          const cycle = t / (4.5 + i * 2.3) + s[i * 3];
          const p = (cycle % 1) * 6;
          if (p > 1) continue;
          const pass = Math.floor(cycle) % 7;
          const x = ((s[i * 3 + 2] + pass * 0.37) % 1) * w;
          const y = horizon * (0.12 + ((s[i * 3 + 1] + pass * 0.23) % 1) * 0.55);
          ctx.globalAlpha = 0.6 * Math.sin(p * Math.PI) * dim;
          ctx.beginPath();
          ctx.moveTo(x + p * 120, y + p * 46);
          ctx.lineTo(x + p * 120 - 46, y + p * 46 - 18);
          ctx.stroke();
        }
        break;
      }
    }
  }
}
