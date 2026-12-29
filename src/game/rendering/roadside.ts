/**
 * The road that builds itself as you play.
 *
 *   level 1  Kerbs        rumble strips in the venue's material
 *   level 2  Guard rails  barriers rise along both edges; locked stems add stripes
 *   level 3  Roadside     the venue's landmarks mark every bar
 *   level 4  Overdrive    lamps blaze, the sky turns, speed streaks
 *
 * From level 1 the road also grows things of its own out of how it is being
 * played (roadGrowth.ts, roadWild.ts), and the landmarks stand taller or
 * shorter with it. Landmarks stand one to a bar so the growth between them
 * stays readable; a stalk whose spot a landmark takes steps aside.
 *
 * Rules that keep it out of the way:
 *   - everything stands OUTSIDE the lanes and is painted under beat lines and notes
 *   - it is anchored to song time, so it travels at exactly note speed
 *   - a new level is built from the horizon toward the player; a lost one sinks
 *   - impacts shake scenery and roadside only, never notes or the judgment line
 *
 * Mobile budget: ~30 rows per side, plain fills and strokes, landmarks and
 * lights pre-rendered to sprites, gradients cached, no shadowBlur or filters.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../types';
import { STEM_THEMES, rgba } from './atmosphere';
import { HighwayGeometry } from './geometry';
import {
  SPECTACLE_SEC,
  SpectacleDeck,
  SpectacleKind,
  drawOverpass,
  drawSkyburst,
} from './roadEvents';
import { IDLE_ROAD, MAX_ROAD_LEVEL, ROAD_LEVEL_NAMES, RoadImpact, RoadSignals } from './roadProgress';
import { Ctx, Landmark, SPRITE_H, SPRITE_W, Surface, paintLandmark } from './roadSprites';
import type { RoadSong, StemRoadStyle } from './roadStyle';
import { RoadWild } from './roadWild';

const ROWS = 30;
const FAR_DEPTH = 0.035;
const TAU = Math.PI * 2;
const SIDES = [-1, 1] as const;
const BUILD_SEC = 1.3;
const SINK_SEC = 2.2;
const DEFAULT_STYLE: StemRoadStyle = { variant: 0, seed: 1, gold: false };

/** All offsets and heights are multiples of the road's half width at that depth. */
const KERB_IN = 0.012;
const KERB_OUT = 0.07;
const WALL_BASE = 0.082;
const WALL_LEAN = 0.022;
const WALL_H = 0.115;
const POST_AT = 0.25;
const POST_H = 0.72;
/** Most a landmark reaches above its foot, lamp included. */
const LANDMARK_TOP = 1;
/** Closest any part of a landmark (light pool) comes to the centre line. */
const LANDMARK_INNER = 0.8;
/** One landmark per bar. */
const LANDMARK_EVERY = 4;

interface Materials {
  kerb: readonly [string, string];
  wall: string;
  trim: string;
  /** Sky at Overdrive: zenith and horizon. */
  dusk: readonly [number, number, number];
  dawn: readonly [number, number, number];
}

const MATERIALS: Record<StemId, Materials> = {
  drums: { kerb: ['#FF7A45', '#3A1C16'], wall: '#2C1611', trim: '#FFB27A', dusk: [120, 20, 8], dawn: [255, 160, 50] },
  bass: { kerb: ['#8B7CFF', '#1E1A4A'], wall: '#17133C', trim: '#8FE4FF', dusk: [35, 10, 120], dawn: [20, 200, 235] },
  guitar: { kerb: ['#E8503A', '#F6DFB4'], wall: '#3B2028', trim: '#FFD27A', dusk: [120, 25, 120], dawn: [255, 175, 55] },
  piano: { kerb: ['#EAF0F7', '#121820'], wall: '#1D2837', trim: '#CFE4FA', dusk: [50, 40, 125], dawn: [255, 170, 165] },
  other: { kerb: ['#4FE3B0', '#DDFBF2'], wall: '#0E2C29', trim: '#A8FFE2', dusk: [10, 75, 105], dawn: [150, 105, 255] },
};

/** Piano kerbs are a keyboard: a black key after these white keys of each octave. */
const BLACK_KEY_AFTER = [true, true, false, true, true, true, false];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

export interface RoadFrame {
  songTime: number;
  lookahead: number;
  /** Seconds of free-running animation (frozen when motion is off). */
  clock: number;
  pulse: number;
  /** 0..1 fade used while the highway is muted or on the title screen. */
  presence: number;
  motion: boolean;
}

/** 0.82..1.18, fixed per tree. */
function treeSize(beat: number, side: number): number {
  const n = Math.sin(beat * 12.9898 + side * 4.137) * 43758.5453;
  return 0.82 + (n - Math.floor(n)) * 0.36;
}

export class Roadside {
  /** Scenery offset of the current rumble, in CSS pixels. */
  shakeX = 0;
  shakeY = 0;

  private song: RoadSong | null = null;
  private signals: RoadSignals = IDLE_ROAD;
  /** Build progress 0..1 of levels 1..4 (index 0 unused). */
  private grow = new Float32Array(MAX_ROAD_LEVEL + 1);
  private heat = 0;
  private lockMix = new Float32Array(SPATIAL_STEM_ORDER.length);
  private stem: StemId | null = null;
  private trauma = 0;
  private rumbleClock = 0;
  private waveAge = -1;
  private waveSize = 0;
  private flashLeft = 0;
  private flashRight = 0;
  private deck = new SpectacleDeck(1);
  private deckSeed = 1;
  private event: { kind: SpectacleKind; seed: number; age: number; label: string; passed: boolean } | null =
    null;

  // Row geometry, rebuilt only when the highway is resized.
  private geom: HighwayGeometry | null = null;
  private depth = new Float32Array(ROWS);
  private y = new Float32Array(ROWS);
  private half = new Float32Array(ROWS);
  private rowEnd = 1;
  /** Depth at which the last part of a landmark has left the screen. */
  private landmarkEnd = 1;
  /** Built height of the barrier per row, this frame. */
  private rise = new Float32Array(ROWS);

  private fades = new Map<string, CanvasGradient>();
  private skies = new Map<StemId, CanvasGradient>();
  private dots = new Map<string, Surface>();
  private softs = new Map<string, Surface>();
  private grounds = new Map<string, Surface>();
  private dawns = new Map<StemId, string>();
  private landmarks = new Map<string, Landmark>();
  private wild = new RoadWild();

  constructor(private createSurface: (w: number, h: number) => Surface) {}

  /** Drops everything painted ahead of time (the GPU can discard it). */
  invalidate(): void {
    this.geom = null;
    this.fades.clear();
    this.skies.clear();
    this.dots.clear();
    this.softs.clear();
    this.grounds.clear();
    this.landmarks.clear();
  }

  setSong(song: RoadSong | null): void {
    this.song = song;
    this.deckSeed = -1;
  }

  setSignals(signals: RoadSignals): void {
    this.signals = signals;
  }

  /** Visible level of construction, 0..1, for the venue behind the road. */
  get energy(): number {
    return (this.grow[1] + this.grow[2] + this.grow[3] + this.grow[4]) / MAX_ROAD_LEVEL;
  }

  hit(lane: number, laneCount: number, isChord: boolean): void {
    const right = (lane + 0.5) / Math.max(1, laneCount);
    const amount = isChord ? 1 : 0.75;
    this.flashLeft = Math.max(this.flashLeft, amount * (right < 0.6 ? 1 : 0));
    this.flashRight = Math.max(this.flashRight, amount * (right > 0.4 ? 1 : 0));
  }

  impact(hit: RoadImpact): void {
    const big = hit.kind === 'fullband' || (hit.kind === 'level' && hit.level === MAX_ROAD_LEVEL);
    const strength = big
      ? 1
      : hit.kind === 'level'
        ? 0.8
        : hit.kind === 'streak'
          ? 0.7
          : hit.kind === 'regain'
            ? 0.45
            : 0.35;
    this.trauma = Math.max(this.trauma, strength);
    this.waveAge = 0;
    this.waveSize = Math.max(this.waveSize, strength);
    // Small wins rumble; only real milestones earn a set piece, one at a time.
    if (hit.kind === 'lock' || hit.kind === 'regain' || this.event) return;
    const label =
      hit.kind === 'fullband'
        ? 'FULL BAND'
        : hit.kind === 'streak'
          ? 'ON A ROLL'
          : ROAD_LEVEL_NAMES[hit.level].toUpperCase();
    this.event = { ...this.deck.next(), age: 0, label, passed: false };
  }

  /** True while anything is still building, sinking, shaking or passing by. */
  get busy(): boolean {
    for (let k = 1; k <= MAX_ROAD_LEVEL; k++) {
      if (this.grow[k] !== (this.signals.level >= k ? 1 : 0)) return true;
    }
    return (
      this.trauma > 0 || this.waveAge >= 0 || this.event !== null || this.flashLeft > 0 || this.flashRight > 0
    );
  }

  update(dt: number, stem: StemId, motion: boolean): void {
    if (stem !== this.stem) {
      // A new stem is a new venue: its road assembles again from the horizon.
      if (this.stem !== null && motion) this.grow.fill(0);
      this.stem = stem;
      this.deckSeed = -1;
      // A rumble, shockwave or set piece belonged to the venue just left.
      this.trauma = 0;
      this.waveAge = -1;
      this.waveSize = 0;
      this.event = null;
      this.flashLeft = 0;
      this.flashRight = 0;
    }
    const style = this.style();
    if (this.deckSeed !== style.seed) {
      this.deckSeed = style.seed;
      this.deck = new SpectacleDeck(style.seed);
    }

    for (let k = 1; k <= MAX_ROAD_LEVEL; k++) {
      const target = this.signals.level >= k ? 1 : 0;
      const value = this.grow[k];
      if (!motion) this.grow[k] = target;
      else if (value < target) this.grow[k] = Math.min(target, value + dt / BUILD_SEC);
      else if (value > target) this.grow[k] = Math.max(target, value - dt / SINK_SEC);
    }
    this.heat += (this.signals.heat - this.heat) * (1 - Math.exp(-dt * 2));
    for (let i = 0; i < this.lockMix.length; i++) {
      const on = (this.signals.locked >> i) & 1;
      this.lockMix[i] += (on - this.lockMix[i]) * (1 - Math.exp(-dt * 3));
      if (Math.abs(on - this.lockMix[i]) < 0.01) this.lockMix[i] = on;
    }

    const decay = Math.exp(-dt * 10);
    this.flashLeft = this.flashLeft * decay > 0.02 ? this.flashLeft * decay : 0;
    this.flashRight = this.flashRight * decay > 0.02 ? this.flashRight * decay : 0;

    if (!motion) {
      this.trauma = 0;
      this.waveAge = -1;
      this.event = null;
    }
    if (this.waveAge >= 0) {
      this.waveAge += dt;
      if (this.waveAge > 0.7) {
        this.waveAge = -1;
        this.waveSize = 0;
      }
    }
    if (this.event) {
      this.event.age += dt;
      const p = this.event.age / SPECTACLE_SEC[this.event.kind];
      // The bridge thumps as it goes over your head.
      if (this.event.kind === 'overpass' && !this.event.passed && p > 0.82) {
        this.event.passed = true;
        this.trauma = Math.max(this.trauma, 0.6);
      }
      if (p >= 1) this.event = null;
    }

    // A quick rattle, like driving over a rumble strip.
    this.trauma = Math.max(0, this.trauma - dt * 1.7);
    this.rumbleClock += dt;
    const amp = this.trauma * this.trauma * (this.geom?.isCompact ? 7 : 10);
    const beat = this.rumbleClock * TAU;
    this.shakeX = amp > 0.2 ? Math.sin(beat * 11) * amp * 0.45 : 0;
    this.shakeY = amp > 0.2 ? Math.sin(beat * 17) * amp : 0;
  }

  private style(): StemRoadStyle {
    return this.song && this.stem ? this.song.stems[this.stem] : DEFAULT_STYLE;
  }

  private ensureRows(g: HighwayGeometry): void {
    if (this.geom === g) return;
    this.geom = g;
    this.fades.clear();
    this.skies.clear();
    // Rows run on past the screen until even the top of a barrier has left it,
    // so walls and rails never stop in mid-air beside the road.
    this.rowEnd = Math.max(
      g.bottomDepth,
      (g.h + 4 - g.topY + g.topHalfW * WALL_H) / Math.max(1, g.depthSpan - g.halfWDiff * WALL_H)
    );
    // A landmark is tall, so its foot leaves the screen long before the rest does.
    // It is kept until its top has dropped off the bottom, or all of it has passed
    // a side edge, whichever comes first. Wide screens need the extra travel; on
    // phones it is already off the sides by the time its foot is gone.
    const offBottom =
      (g.h - g.topY + LANDMARK_TOP * g.topHalfW) / Math.max(1, g.depthSpan - LANDMARK_TOP * g.halfWDiff);
    const offSides = (g.w / 2 / LANDMARK_INNER - g.topHalfW) / Math.max(1, g.halfWDiff);
    this.landmarkEnd = Math.max(g.bottomDepth + 0.2, Math.min(offBottom, offSides));
    for (let i = 0; i < ROWS; i++) {
      // Rows crowd toward the horizon, where perspective changes fastest.
      const f = Math.pow(i / (ROWS - 1), 1.35);
      this.depth[i] = FAR_DEPTH + f * (this.rowEnd - FAR_DEPTH);
      this.y[i] = g.topY + this.depth[i] * g.depthSpan;
      this.half[i] = g.topHalfW + this.depth[i] * g.halfWDiff;
    }
  }

  /** How much of a level exists at this depth: it is laid from the horizon down. */
  private built(level: number, depth: number): number {
    const grow = this.grow[level];
    if (grow <= 0) return 0;
    if (grow >= 1) return 1;
    const t = clamp01((grow * 1.4 - Math.min(1, depth / this.geom!.bottomDepth)) / 0.4);
    const inv = 1 - t;
    return 1 - inv * inv * inv;
  }

  private fade(ctx: Ctx, g: HighwayGeometry, color: string): CanvasGradient {
    let grad = this.fades.get(color);
    if (!grad) {
      const n = parseInt(color.slice(1), 16);
      const rgb = `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
      grad = ctx.createLinearGradient(0, g.topY, 0, g.topY + g.depthSpan * 0.3);
      grad.addColorStop(0, `rgba(${rgb},0)`);
      grad.addColorStop(1, `rgba(${rgb},1)`);
      this.fades.set(color, grad);
    }
    return grad;
  }

  private dot(color: string, core = '255,255,255'): Surface {
    const key = `${color}|${core}`;
    let s = this.dots.get(key);
    if (s) return s;
    s = this.createSurface(48, 48);
    const c = s.getContext('2d') as Ctx | null;
    if (c) {
      const n = parseInt(color.slice(1), 16);
      const rgb = `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
      const grad = c.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, `rgba(${core},0.95)`);
      grad.addColorStop(0.25, `rgba(${rgb},0.8)`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = grad;
      c.fillRect(0, 0, 48, 48);
    }
    this.dots.set(key, s);
    return s;
  }

  /** A soft light with no hot centre, for glows large enough to sit behind things. */
  private soft(color: string): Surface {
    let s = this.softs.get(color);
    if (!s) {
      s = this.dot(color, `${parseInt(color.slice(1, 3), 16)},${parseInt(color.slice(3, 5), 16)},${parseInt(color.slice(5, 7), 16)}`);
      this.softs.set(color, s);
    }
    return s;
  }

  /**
   * Where something growing meets the soil: a dark contact shadow inside a very
   * faint spill of its own light, so it reads on dark and bright ground alike.
   */
  private ground(color: string): Surface {
    let s = this.grounds.get(color);
    if (s) return s;
    s = this.createSurface(96, 96);
    const c = s.getContext('2d') as Ctx | null;
    if (c) {
      const n = parseInt(color.slice(1), 16);
      const rgb = `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
      const spill = c.createRadialGradient(48, 48, 0, 48, 48, 48);
      spill.addColorStop(0, `rgba(${rgb},0.3)`);
      spill.addColorStop(0.55, `rgba(${rgb},0.14)`);
      spill.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = spill;
      c.fillRect(0, 0, 96, 96);
      const shade = c.createRadialGradient(48, 48, 0, 48, 48, 30);
      shade.addColorStop(0, 'rgba(0,0,0,0.85)');
      shade.addColorStop(0.5, 'rgba(0,0,0,0.5)');
      shade.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = shade;
      c.fillRect(0, 0, 96, 96);
    }
    this.grounds.set(color, s);
    return s;
  }

  private landmark(stem: StemId, variant: 0 | 1): Landmark {
    const key = `${stem}${variant}`;
    let mark = this.landmarks.get(key);
    if (!mark) {
      const surface = this.createSurface(SPRITE_W, SPRITE_H);
      const c = surface.getContext('2d') as Ctx | null;
      const lamp = c ? paintLandmark(c, stem, variant) : { x: 0.5, y: 0.25 };
      mark = { surface, lampX: lamp.x, lampY: lamp.y, lampScale: lamp.scale ?? 1 };
      this.landmarks.set(key, mark);
    }
    return mark;
  }

  /** Brightness of the run's lights this frame. */
  private lightLevel(frame: RoadFrame): number {
    const intensity = this.song?.intensity ?? [];
    const surge = intensity[Math.max(0, Math.min(intensity.length - 1, Math.floor(frame.songTime)))] ?? 0.5;
    // Recent misses dim the lights; they recover within seconds.
    return frame.presence * (1 - 0.6 * this.signals.scar) * (0.78 + 0.22 * surge);
  }

  /** The parts that live in the sky. Paint before the road surface. */
  drawBackdrop(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: RoadFrame): void {
    const master = frame.presence;
    if (master <= 0.01) return;
    const lights = this.lightLevel(frame);

    this.drawSky(ctx, g, stem, frame, lights);
    if (this.event?.kind === 'skyburst') {
      const mat = MATERIALS[stem];
      drawSkyburst(
        ctx,
        g,
        stem,
        this.event.age,
        this.event.seed,
        this.dot(mat.trim),
        this.soft(STEM_THEMES[stem].accent),
        master
      );
    }
    this.drawStreaks(ctx, g, stem, frame, lights);
    ctx.globalAlpha = 1;
  }

  /** Kerbs, barriers and everything that stands on or beside the road. */
  draw(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: RoadFrame): void {
    this.ensureRows(g);
    const master = frame.presence;
    if (master <= 0.01) return;
    const song = this.song;
    const beatSec = song?.beatSec ?? 0.5;
    const first = song?.firstBeat ?? 0;
    const lights = this.lightLevel(frame);

    /** Beats from `firstBeat` at a given depth, and the reverse. */
    const q = g.perspectiveRatio;
    const beatAt = (d: number) =>
      (frame.songTime + ((1 - d) / (d * (q - 1) + 1)) * frame.lookahead - first) / beatSec;
    const depthAt = (beat: number) => {
      const rem = (first + beat * beatSec - frame.songTime) / frame.lookahead;
      return (1 - rem) / (1 + rem * (q - 1));
    };
    const farBeat = beatAt(FAR_DEPTH);
    const nearBeat = beatAt(g.bottomDepth + 0.25);

    // Behind the posts: it is rooted farther from the road than they are.
    if (this.grow[1] > 0) {
      this.wild.draw(ctx, g, stem, this.signals.trail, this.signals.locked, {
        songTime: frame.songTime,
        lookahead: frame.lookahead,
        alpha: lights,
        trim: MATERIALS[stem].trim,
        built: (d) => this.built(1, d),
        dot: (color) => this.dot(color),
        bark: MATERIALS[stem].wall,
        ground: (color) => this.ground(color),
        // A landmark takes the bar line: that beat's stalk gives way as it is
        // built, so the two never tangle.
        crowded: (at, d) => {
          if (this.grow[3] <= 0) return 0;
          const inBar = ((Math.round((at - first) / beatSec) % LANDMARK_EVERY) + LANDMARK_EVERY) % LANDMARK_EVERY;
          return inBar === 0 ? this.built(3, d) : 0;
        },
        farDepth: FAR_DEPTH,
        endDepth: this.landmarkEnd,
      });
    }
    if (this.grow[3] > 0) {
      const lastBeat = beatAt(this.landmarkEnd);
      this.drawLandmarks(ctx, g, stem, frame, lights, depthAt, lastBeat, farBeat);
    }
    if (this.grow[2] > 0) this.drawBarrier(ctx, g, stem, frame, lights, depthAt, nearBeat, farBeat);
    if (this.grow[1] > 0) this.drawKerbs(ctx, g, stem, master, depthAt, nearBeat, farBeat);
    this.drawFlashes(ctx, g, stem, master);
    this.drawWave(ctx, g, stem, lights);
    this.drawLightRun(ctx, g, stem, master);
    if (this.event?.kind === 'overpass') {
      drawOverpass(
        ctx,
        g,
        stem,
        this.event.age / SPECTACLE_SEC.overpass,
        this.event.label,
        this.dot(MATERIALS[stem].trim),
        master
      );
    }
    ctx.globalAlpha = 1;
  }

  /** The venue's sky turns from dusk to blaze as the road grows. */
  private drawSky(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: RoadFrame, lights: number): void {
    const energy = this.energy;
    if (energy <= 0.01) return;
    const end = g.topY + g.depthSpan * 0.3;
    let sky = this.skies.get(stem);
    if (!sky) {
      const { dusk, dawn } = MATERIALS[stem];
      sky = ctx.createLinearGradient(0, 0, 0, end);
      const horizon = clamp01((g.topY + g.depthSpan * 0.04) / end);
      sky.addColorStop(0, rgba(dusk, 0.35));
      sky.addColorStop(horizon * 0.6, rgba(dusk, 0.7));
      sky.addColorStop(horizon, rgba(dawn, 0.75));
      sky.addColorStop(horizon + (1 - horizon) * 0.4, rgba(dawn, 0.16));
      sky.addColorStop(1, rgba(dawn, 0));
      this.skies.set(stem, sky);
    }
    const hot = this.grow[MAX_ROAD_LEVEL];
    ctx.globalAlpha = lights * (0.18 * energy + 0.18 * hot);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, g.w, end);

    // A rising sun on the horizon, the thing you are driving toward.
    const { dawn } = MATERIALS[stem];
    let color = this.dawns.get(stem);
    if (!color) {
      color = `#${((1 << 24) | (dawn[0] << 16) | (dawn[1] << 8) | dawn[2]).toString(16).slice(1)}`;
      this.dawns.set(stem, color);
    }
    const size = g.judgeHalfW * (0.9 + 1.5 * energy + 0.08 * frame.pulse);
    ctx.globalAlpha = lights * (0.18 * energy + 0.14 * hot);
    ctx.drawImage(this.soft(color), g.centerX - size, g.topY - size * 0.34, size * 2, size * 0.8);
  }

  /** Overdrive: light streaming past on both flanks. */
  private drawStreaks(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: RoadFrame, lights: number): void {
    const hot = this.grow[MAX_ROAD_LEVEL];
    if (hot <= 0 || !frame.motion) return;
    const reach = Math.max(g.w * 0.62, g.h * 0.55);
    ctx.strokeStyle = MATERIALS[stem].trim;
    ctx.lineCap = 'round';
    for (let i = 0; i < 18; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const speed = 0.3 + 0.35 * this.heat + (i % 5) * 0.04;
      const p = (frame.clock * speed + i * 0.618) % 1;
      // Between just above the horizon and well clear of the road's own slope.
      const angle = -0.3 + ((i * 0.377) % 1) * 1.05;
      const r = 40 + p * p * reach;
      const length = 8 + p * 70;
      const dx = Math.cos(angle) * side;
      const dy = Math.sin(angle);
      ctx.globalAlpha = lights * hot * Math.sin(p * Math.PI) * 0.34;
      ctx.lineWidth = 0.8 + p * 1.8;
      ctx.beginPath();
      ctx.moveTo(g.centerX + dx * r, g.topY + dy * r);
      ctx.lineTo(g.centerX + dx * (r + length), g.topY + dy * (r + length));
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  private drawLandmarks(
    ctx: Ctx,
    g: HighwayGeometry,
    stem: StemId,
    frame: RoadFrame,
    lights: number,
    depthAt: (beat: number) => number,
    nearBeat: number,
    farBeat: number
  ): void {
    const mark = this.landmark(stem, this.style().variant);
    const mat = MATERIALS[stem];
    const lamp = this.dot(mat.trim);
    const beatSec = this.song?.beatSec ?? 0.5;
    const first = this.song?.firstBeat ?? 0;
    const pool = this.soft(STEM_THEMES[stem].accent);
    const hot = this.grow[MAX_ROAD_LEVEL];

    // Far to near, one per bar.
    for (
      let beat = Math.floor(farBeat / LANDMARK_EVERY) * LANDMARK_EVERY;
      beat >= nearBeat;
      beat -= LANDMARK_EVERY
    ) {
      const d = depthAt(beat);
      if (d < FAR_DEPTH || d > this.landmarkEnd) continue;
      const built = this.built(3, d);
      if (built <= 0) continue;
      const half = g.topHalfW + d * g.halfWDiff;
      const y = g.topY + d * g.depthSpan;
      const fullHeight = half * POST_H * built;
      const fullWidth = half * POST_H * (SPRITE_W / SPRITE_H);
      // Held back a little at the horizon, where many would crowd into a smear.
      const fade = smoothstep(FAR_DEPTH, 0.3, d);

      // The growth cell laid as this post appeared on the horizon, if any.
      const trail = this.signals.trail;
      const cell = trail.length
        ? trail[Math.round((first + beat * beatSec - frame.lookahead - trail[0].at) / beatSec)]
        : undefined;

      for (const side of SIDES) {
        // Trees never grow identical: each keeps its own size for as long as it is on screen.
        const vigor = cell ? (side < 0 ? cell.left : cell.right) : 0.45;
        const size = (stem === 'other' ? treeSize(beat, side) : 1) * (0.84 + 0.36 * vigor);
        const height = fullHeight * size;
        const width = fullWidth * size;
        const x = g.centerX + side * half * (1 + POST_AT);
        const lampX = x - side * (mark.lampX - 0.5) * width;
        const lampY = y - height * (1 - mark.lampY);

        ctx.globalAlpha = fade * lights * (0.16 + 0.16 * hot);
        ctx.drawImage(pool, x - half * 0.3, y - half * 0.08, half * 0.6, half * 0.16);

        ctx.globalAlpha = fade * frame.presence;
        if (side < 0) {
          ctx.drawImage(mark.surface, x - width / 2, y - height, width, height);
        } else {
          ctx.save();
          ctx.translate(x, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(mark.surface, -width / 2, y - height, width, height);
          ctx.restore();
        }

        const glow =
          half * (0.2 + 0.16 * hot + 0.08 * this.heat + 0.06 * frame.pulse) * built * mark.lampScale;
        ctx.globalAlpha = fade * lights * (0.55 + 0.35 * hot);
        ctx.drawImage(lamp, lampX - glow / 2, lampY - glow / 2, glow, glow);
      }

    }
  }

  /** Screen x on one side, `offset` half-widths outside the road edge at a row. */
  private edge(g: HighwayGeometry, side: number, i: number, offset: number): number {
    return g.centerX + side * this.half[i] * (1 + offset);
  }

  /** A line along the barrier face at `level` of its height. */
  private rail(ctx: Ctx, g: HighwayGeometry, side: number, level: number, offset = 0): void {
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < ROWS; i++) {
      if (this.rise[i] <= 0) {
        pen = false;
        continue;
      }
      const x = this.edge(g, side, i, WALL_BASE + WALL_LEAN * level + offset);
      const y = this.y[i] - this.rise[i] * level;
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    }
    ctx.stroke();
  }

  private drawBarrier(
    ctx: Ctx,
    g: HighwayGeometry,
    stem: StemId,
    frame: RoadFrame,
    lights: number,
    depthAt: (beat: number) => number,
    nearBeat: number,
    farBeat: number
  ): void {
    const mat = MATERIALS[stem];
    const u = Math.max(0.7, Math.min(1.25, g.unitScale * 1.2));
    const open = stem === 'guitar' || stem === 'piano';
    for (let i = 0; i < ROWS; i++) this.rise[i] = this.half[i] * WALL_H * this.built(2, this.depth[i]);

    for (const side of SIDES) {
      // The face: solid for the foundry, the deep and the ice; see-through railings elsewhere.
      ctx.beginPath();
      for (let i = 0; i < ROWS; i++) ctx.lineTo(this.edge(g, side, i, WALL_BASE), this.y[i]);
      for (let i = ROWS - 1; i >= 0; i--) {
        ctx.lineTo(this.edge(g, side, i, WALL_BASE + WALL_LEAN), this.y[i] - this.rise[i]);
      }
      ctx.fillStyle = this.fade(ctx, g, mat.wall);
      ctx.globalAlpha = frame.presence * (open ? 0.45 : stem === 'other' ? 0.72 : 0.95);
      ctx.fill();

      ctx.strokeStyle = this.fade(ctx, g, mat.trim);
      ctx.globalAlpha = lights * 0.95;
      ctx.lineWidth = Math.max(1.2, 2.4 * u);
      this.rail(ctx, g, side, 1);
      if (open) {
        ctx.globalAlpha = lights * 0.55;
        this.rail(ctx, g, side, 0.55);
      }

      // Every locked stem paints its colour along the barrier: the band, riding with you.
      for (let s = 0; s < this.lockMix.length; s++) {
        const mix = this.lockMix[s];
        if (mix <= 0.02) continue;
        ctx.strokeStyle = this.fade(ctx, g, STEM_THEMES[SPATIAL_STEM_ORDER[s]].accent);
        ctx.globalAlpha = lights * mix;
        ctx.lineWidth = Math.max(1, 1.8 * u);
        this.rail(ctx, g, side, 0.16 + s * 0.17, 0.004);
      }
    }

    // Details on the face, two per beat.
    const gold = this.style().gold;
    const reflector = this.dot(gold ? '#FFC93C' : mat.trim, gold ? '255,240,180' : '255,255,255');
    const detail = this.fade(ctx, g, mat.trim);
    ctx.fillStyle = detail;
    ctx.strokeStyle = detail;
    for (let n = Math.floor(farBeat * 2); n >= nearBeat * 2; n--) {
      const d = depthAt(n / 2);
      if (d < 0.08 || d > this.rowEnd) continue;
      const built = this.built(2, d);
      if (built <= 0) continue;
      const half = g.topHalfW + d * g.halfWDiff;
      const y = g.topY + d * g.depthSpan;
      const h = half * WALL_H * built;
      const onBeat = n % 2 === 0;
      for (const side of SIDES) {
        const at = (level: number) => g.centerX + side * half * (1 + WALL_BASE + WALL_LEAN * level);
        ctx.globalAlpha = lights * 0.8;
        if (stem === 'drums') {
          // Furnace slots glowing through the iron.
          if (onBeat) ctx.fillRect(at(0.5) - half * 0.008, y - h * 0.78, half * 0.016, h * 0.58);
        } else if (stem === 'bass') {
          // Woofers set into the wall; they thump with the beat.
          const r = h * (onBeat ? 0.34 + 0.08 * frame.pulse : 0.18);
          ctx.lineWidth = Math.max(0.8, half * 0.007);
          ctx.beginPath();
          ctx.ellipse(at(0.5), y - h * 0.5, r * 0.5, r, 0, 0, TAU);
          ctx.stroke();
        } else if (stem === 'guitar') {
          if (onBeat) ctx.fillRect(at(0.5) - half * 0.009, y - h, half * 0.018, h);
        } else if (stem === 'piano') {
          // Balusters.
          ctx.fillRect(at(0.5) - half * 0.006, y - h, half * 0.012, h);
        } else {
          // Ice pickets with rounded caps.
          ctx.globalAlpha = lights * 0.4;
          ctx.fillRect(at(0.5) - half * 0.014, y - h * 0.86, half * 0.028, h * 0.86);
          ctx.beginPath();
          ctx.arc(at(0.5), y - h * 0.86, half * 0.014, Math.PI, 0);
          ctx.fill();
        }
        if (onBeat) {
          const size = half * (gold ? 0.075 : 0.055);
          ctx.globalAlpha = lights * smoothstep(0.08, 0.3, d);
          ctx.drawImage(reflector, at(1) - size / 2, y - h - size / 2, size, size);
        }
      }
    }

    // Overdrive: a bright dash per beat runs along the top of both barriers.
    const hot = this.grow[MAX_ROAD_LEVEL];
    if (hot <= 0) return;
    ctx.strokeStyle = '#FFFFFF';
    for (let beat = Math.floor(farBeat); beat >= nearBeat - 1; beat--) {
      const a = depthAt(beat + 0.22);
      const b = depthAt(beat);
      if (a < 0.1 || a > this.rowEnd || b < a) continue;
      const nearD = Math.min(b, this.rowEnd);
      const built = this.built(4, a);
      if (built <= 0) continue;
      ctx.globalAlpha = lights * built * smoothstep(0.1, 0.4, a) * (0.55 + 0.45 * this.heat);
      ctx.lineWidth = Math.max(1.2, (g.topHalfW + a * g.halfWDiff) * 0.018);
      ctx.beginPath();
      for (const side of SIDES) {
        for (let k = 0; k <= 1; k++) {
          const d = k === 0 ? a : nearD;
          const half = g.topHalfW + d * g.halfWDiff;
          const x = g.centerX + side * half * (1 + WALL_BASE + WALL_LEAN);
          const y = g.topY + d * g.depthSpan - half * WALL_H * this.built(2, d);
          if (k === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  }

  private kerbQuad(ctx: Ctx, g: HighwayGeometry, a: number, b: number, inner: number, outer: number): void {
    const ha = g.topHalfW + a * g.halfWDiff;
    const hb = g.topHalfW + b * g.halfWDiff;
    const ya = g.topY + a * g.depthSpan;
    const yb = g.topY + b * g.depthSpan;
    for (const side of SIDES) {
      ctx.moveTo(g.centerX + side * ha * (1 + inner), ya);
      ctx.lineTo(g.centerX + side * ha * (1 + outer), ya);
      ctx.lineTo(g.centerX + side * hb * (1 + outer), yb);
      ctx.lineTo(g.centerX + side * hb * (1 + inner), yb);
      ctx.closePath();
    }
  }

  private drawKerbs(
    ctx: Ctx,
    g: HighwayGeometry,
    stem: StemId,
    master: number,
    depthAt: (beat: number) => number,
    nearBeat: number,
    farBeat: number
  ): void {
    const [light, dark] = MATERIALS[stem].kerb;
    const keys = stem === 'piano';
    const per = keys ? 3 : 2;
    const width = keys ? KERB_OUT + 0.02 : KERB_OUT;
    for (let n = Math.floor(farBeat * per); n >= nearBeat * per - 1; n--) {
      const a = Math.max(FAR_DEPTH, depthAt((n + 1) / per));
      const b = Math.min(g.bottomDepth, depthAt(n / per));
      if (b <= a) continue;
      const built = this.built(1, a);
      if (built <= 0) continue;
      const alpha = master * smoothstep(FAR_DEPTH, 0.26, (a + b) / 2);
      const outer = KERB_IN + (width - KERB_IN) * built;
      const even = ((n % 2) + 2) % 2 === 0;

      ctx.beginPath();
      if (keys) {
        // White keys with a hairline gap between them, black keys on top.
        this.kerbQuad(ctx, g, a + (b - a) * 0.08, b, KERB_IN, outer);
        ctx.fillStyle = light;
        ctx.globalAlpha = alpha * 0.82;
        ctx.fill();
        if (BLACK_KEY_AFTER[((n % 7) + 7) % 7]) {
          ctx.beginPath();
          this.kerbQuad(ctx, g, a - (b - a) * 0.22, a + (b - a) * 0.3, KERB_IN, KERB_IN + (outer - KERB_IN) * 0.62);
          ctx.fillStyle = dark;
          ctx.globalAlpha = alpha;
          ctx.fill();
        }
      } else {
        this.kerbQuad(ctx, g, a, b, KERB_IN, outer);
        ctx.fillStyle = even ? light : dark;
        ctx.globalAlpha = alpha * (even ? 0.8 : 0.9);
        ctx.fill();
      }
    }
  }

  /** A hit lights the kerb beside the lane you struck. */
  private drawFlashes(ctx: Ctx, g: HighwayGeometry, stem: StemId, master: number): void {
    if (this.flashLeft <= 0 && this.flashRight <= 0) return;
    const sprite = this.dot(STEM_THEMES[stem].accent);
    const depth = 0.93;
    const half = g.topHalfW + depth * g.halfWDiff;
    const y = g.topY + depth * g.depthSpan;
    for (const side of SIDES) {
      const amount = side < 0 ? this.flashLeft : this.flashRight;
      if (amount <= 0) continue;
      ctx.globalAlpha = amount * master * (0.55 + 0.45 * this.grow[1]);
      const x = g.centerX + side * half * 1.02;
      const w = half * (0.12 + 0.08 * this.grow[1]);
      ctx.drawImage(sprite, x - w / 2, y - w * 1.3, w, w * 2.6);
    }
  }

  /** The shockwave of an impact: from your hands out to the horizon. */
  private drawWave(ctx: Ctx, g: HighwayGeometry, stem: StemId, lights: number): void {
    if (this.waveAge < 0) return;
    const p = this.waveAge / 0.7;
    const depth = Math.max(FAR_DEPTH, (1 - p) * (1 - p));
    const length = 0.02 + 0.12 * depth;
    const fade = (1 - p) * this.waveSize * lights * smoothstep(FAR_DEPTH, 0.2, depth);
    if (fade <= 0.01) return;
    ctx.fillStyle = MATERIALS[stem].trim;
    ctx.beginPath();
    this.kerbQuad(ctx, g, Math.max(FAR_DEPTH, depth - length), depth, 0, 0.16);
    ctx.globalAlpha = fade * 0.85;
    ctx.fill();
    // A faint crest across the deck, under the notes.
    const half = g.topHalfW + depth * g.halfWDiff;
    const y = g.topY + depth * g.depthSpan;
    ctx.globalAlpha = fade * 0.28;
    ctx.fillRect(g.centerX - half, y - 2, half * 2, 3);
  }

  private drawLightRun(ctx: Ctx, g: HighwayGeometry, stem: StemId, master: number): void {
    if (this.event?.kind !== 'lightrun') return;
    const p = this.event.age / SPECTACLE_SEC.lightrun;
    const sprite = this.dot(MATERIALS[stem].trim);
    const own = this.dot(STEM_THEMES[stem].accent);
    for (let wave = 0; wave < 3; wave++) {
      const t = p * 1.6 - wave * 0.28;
      if (t <= 0 || t >= 1) continue;
      for (let k = 0; k < 5; k++) {
        const d = t * t * (g.bottomDepth + 0.1) - k * 0.035 * t;
        if (d < FAR_DEPTH) continue;
        const half = g.topHalfW + d * g.halfWDiff;
        const y = g.topY + d * g.depthSpan;
        const size = half * (0.34 - k * 0.048);
        ctx.globalAlpha = master * smoothstep(FAR_DEPTH, 0.2, d) * (1 - k / 6);
        for (const side of SIDES) {
          const x = g.centerX + side * half * 1.06;
          ctx.drawImage(wave === 1 ? own : sprite, x - size / 2, y - size / 2, size, size);
        }
      }
    }
  }
}
