/**
 * The stage answering how well the run is going. One simple build, in order:
 *
 *   level 1  Footlights   lamps along both edges of the road, one per beat
 *   level 2  Light rails  a lit rail outside the lamps; locked stems colour it
 *   level 3  Crowd        the audience shows up in the front corners
 *   level 4  Encore       the crowd's lights go up and the lamps blaze
 *
 * Everything stays outside the lanes and is painted under beat lines and notes.
 * Lamps are anchored to song time, so they travel at exactly note speed.
 */
import { projectTimeToDepth } from '../engine/projection';
import { LANE_COUNT, SPATIAL_STEM_ORDER, StemId } from '../types';
import { Rgb, STEM_THEMES, rgba } from './atmosphere';
import type { HighwayGeometry } from './geometry';
import { AnyCanvas, AnyCanvasCtx, SurfaceFactory, get2dCtx } from './paint/canvas';
import { IDLE_ROAD, MAX_ROAD_LEVEL, RoadImpact, RoadSignals } from './roadProgress';
import type { RoadSong } from './roadStyle';

/** Offsets from the centre line, in road half widths. */
const LAMP_AT = 1.14;
const RAIL_AT = 1.23;
const BUILD_SEC = 1.1;
const SINK_SEC = 1.8;
const WAVE_SEC = 0.8;
const HEADS = 14;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export interface FootFrame {
  songTime: number;
  lookahead: number;
  pulse: number;
  clock: number;
  presence: number;
  motion: boolean;
}

export class Footlights {
  private song: RoadSong | null = null;
  private signals: RoadSignals = IDLE_ROAD;
  /** Build progress 0..1 of levels 1..4 (index 0 unused). */
  private grow = new Float32Array(MAX_ROAD_LEVEL + 1);
  private waveAge = -1;
  private waveSize = 0;
  private flashLeft = 0;
  private flashRight = 0;
  private sprites = new Map<string, AnyCanvas>();
  /** Rail colours, rebuilt only when the stem or the locks change. */
  private rails: string[] = [];
  private railKey = '';

  constructor(private createSurface: SurfaceFactory) {}

  invalidate(): void {
    this.sprites.clear();
  }

  setSong(song: RoadSong | null): void {
    this.song = song;
  }

  setSignals(signals: RoadSignals): void {
    this.signals = signals;
  }

  /** How much is built, 0..1. */
  get energy(): number {
    return (this.grow[1] + this.grow[2] + this.grow[3] + this.grow[4]) / MAX_ROAD_LEVEL;
  }

  /** True while anything is still building, sinking or passing by. */
  get busy(): boolean {
    for (let k = 1; k <= MAX_ROAD_LEVEL; k++) {
      if (this.grow[k] !== (this.signals.level >= k ? 1 : 0)) return true;
    }
    return this.waveAge >= 0 || this.flashLeft > 0 || this.flashRight > 0;
  }

  hit(lane: number): void {
    const across = (lane + 0.5) / LANE_COUNT;
    if (across < 0.6) this.flashLeft = 1;
    if (across > 0.4) this.flashRight = 1;
  }

  /** A milestone sends a wave of light up the lamps. */
  impact(hit: RoadImpact): void {
    this.waveAge = 0;
    this.waveSize = hit.kind === 'fullband' || hit.level === MAX_ROAD_LEVEL ? 1 : 0.65;
  }

  update(dt: number, motion: boolean): void {
    for (let k = 1; k <= MAX_ROAD_LEVEL; k++) {
      const target = this.signals.level >= k ? 1 : 0;
      const value = this.grow[k];
      if (!motion) this.grow[k] = target;
      else if (value < target) this.grow[k] = Math.min(target, value + dt / BUILD_SEC);
      else if (value > target) this.grow[k] = Math.max(target, value - dt / SINK_SEC);
    }
    const decay = Math.exp(-dt * 10);
    this.flashLeft = this.flashLeft * decay > 0.02 ? this.flashLeft * decay : 0;
    this.flashRight = this.flashRight * decay > 0.02 ? this.flashRight * decay : 0;
    if (this.waveAge >= 0) {
      this.waveAge += dt;
      if (this.waveAge > WAVE_SEC || !motion) this.waveAge = -1;
    }
  }

  private dot(color: Rgb): AnyCanvas {
    const key = color.join(',');
    let sprite = this.sprites.get(key);
    if (sprite) return sprite;
    sprite = this.createSurface(48, 48);
    const c = get2dCtx(sprite, true);
    if (c) {
      const grad = c.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.18, rgba(color, 0.95));
      grad.addColorStop(0.5, rgba(color, 0.28));
      grad.addColorStop(1, rgba(color, 0));
      c.fillStyle = grad;
      c.fillRect(0, 0, 48, 48);
    }
    this.sprites.set(key, sprite);
    return sprite;
  }

  /** Heads and shoulders, painted once and reused for both corners. */
  private crowd(): AnyCanvas {
    let sprite = this.sprites.get('crowd');
    if (sprite) return sprite;
    sprite = this.createSurface(512, 128);
    const c = get2dCtx(sprite, true);
    if (c) {
      c.fillStyle = '#030305';
      for (let i = 0; i < HEADS; i++) {
        const x = (i + 0.5) * (512 / HEADS) + ((i * 37) % 13) - 6;
        const y = 52 + ((i * 53) % 34);
        c.beginPath();
        c.arc(x, y, 17, 0, Math.PI * 2);
        c.fill();
        c.beginPath();
        c.ellipse(x, y + 44, 30, 30, 0, 0, Math.PI * 2);
        c.fill();
        c.fillRect(x - 30, y + 44, 60, 128);
      }
    }
    this.sprites.set('crowd', sprite);
    return sprite;
  }

  /** The played stem's colour first, then one segment for each other locked stem. */
  private railColors(stem: StemId): readonly string[] {
    const key = `${stem}|${this.signals.locked}`;
    if (key !== this.railKey) {
      this.railKey = key;
      this.rails = [rgba(STEM_THEMES[stem].glow, 0.9)];
      SPATIAL_STEM_ORDER.forEach((other, i) => {
        if (other !== stem && (this.signals.locked >> i) & 1) this.rails.push(rgba(STEM_THEMES[other].glow, 0.9));
      });
    }
    return this.rails;
  }

  draw(ctx: AnyCanvasCtx, g: HighwayGeometry, stem: StemId, frame: FootFrame): void {
    const grow = this.grow;
    if (grow[1] <= 0 && this.flashLeft <= 0 && this.flashRight <= 0) return;
    const song = this.song;
    const { songTime, lookahead, pulse, clock, presence, motion } = frame;
    const theme = STEM_THEMES[stem];
    const prevAlpha = ctx.globalAlpha;
    const heat = this.signals.heat;
    const health = 1 - 0.5 * this.signals.scar;
    const encore = grow[4];

    // Light rails, split into segments that take the colours of locked stems.
    if (grow[2] > 0) {
      const colors = this.railColors(stem);
      ctx.lineWidth = Math.max(1.2, 3 * g.unitScale);
      ctx.globalAlpha = presence * health * (0.55 + 0.25 * encore + 0.15 * pulse);
      // Laid from the horizon toward the player.
      const end = g.bottomDepth * grow[2];
      for (let i = 0; i < colors.length; i++) {
        const from = (end * i) / colors.length;
        const to = (end * (i + 1)) / colors.length;
        ctx.strokeStyle = colors[i];
        ctx.beginPath();
        for (const side of [-1, 1]) {
          ctx.moveTo(g.centerX + side * (g.topHalfW + from * g.halfWDiff) * RAIL_AT, g.topY + from * g.depthSpan);
          ctx.lineTo(g.centerX + side * (g.topHalfW + to * g.halfWDiff) * RAIL_AT, g.topY + to * g.depthSpan);
        }
        ctx.stroke();
      }
    }

    // Footlights: one lamp per beat per side.
    if (song && song.beatSec > 0 && (grow[1] > 0 || this.flashLeft > 0 || this.flashRight > 0)) {
      const lamp = this.dot(theme.glow);
      const wave = this.waveAge >= 0 ? (1 - this.waveAge / WAVE_SEC) * g.bottomDepth : -9;
      const first = Math.floor((songTime - lookahead - song.firstBeat) / song.beatSec);
      const count = Math.ceil((lookahead * 2.2) / song.beatSec);
      for (let k = 0; k <= count; k++) {
        const beat = song.firstBeat + (first + k) * song.beatSec;
        const depth = projectTimeToDepth(beat, songTime, lookahead, g.perspectiveRatio);
        if (depth < 0.06 || depth > g.bottomDepth) continue;
        const built = clamp01(grow[1] * 1.6 - (depth / g.bottomDepth) * 0.6);
        const half = g.topHalfW + depth * g.halfWDiff;
        const y = g.topY + depth * g.depthSpan;
        const ridden = Math.abs(depth - wave) < 0.18 ? this.waveSize : 0;
        for (const side of [-1, 1]) {
          const flash = side < 0 ? this.flashLeft : this.flashRight;
          const alpha = presence * clamp01(built * health * (0.5 + 0.25 * heat + 0.2 * pulse + 0.2 * encore) + ridden + flash * 0.35);
          if (alpha <= 0.01) continue;
          const size = half * (0.13 + 0.05 * encore + 0.06 * ridden);
          ctx.globalAlpha = alpha;
          ctx.drawImage(lamp, g.centerX + side * half * LAMP_AT - size / 2, y - size / 2, size, size);
        }
      }
    }

    // The crowd, in the bottom corners beside the road.
    if (grow[3] > 0) {
      const heads = this.crowd();
      const height = Math.min(g.h * 0.13, 110);
      const width = height * 4;
      const bob = motion ? pulse * height * 0.06 : 0;
      const edge = g.topHalfW + ((g.h - height * 0.5 - g.topY) / g.depthSpan) * g.halfWDiff * RAIL_AT;
      const room = g.centerX - edge;
      // Upright phones have no corner beside the road: the front row just peeks in.
      const reach = Math.max(room, g.w * 0.13);
      const rise = (1 - grow[3]) * height + height * 0.12;
      for (const side of [-1, 1]) {
        const x = side < 0 ? reach - width : g.w - reach;
        ctx.globalAlpha = 0.94;
        ctx.drawImage(heads, x, g.h - height + rise - bob, width, height);
        // Phones and lighters held up.
        const light = this.dot(theme.spark);
        for (let i = 0; i < 5; i++) {
          const lx = side < 0 ? reach * (0.12 + i * 0.19) : g.w - reach * (0.12 + i * 0.19);
          const sway = motion ? Math.sin(clock * 2 + i * 1.7 + side) * height * 0.07 : 0;
          const ly = g.h - height * (0.82 + 0.3 * encore + (i % 2) * 0.12) + rise - bob;
          const size = height * (0.16 + 0.1 * encore);
          ctx.globalAlpha = presence * (0.35 + 0.55 * encore);
          ctx.drawImage(light, lx + sway - size / 2, ly - size / 2, size, size);
        }
      }
    }
    ctx.globalAlpha = prevAlpha;
  }
}
