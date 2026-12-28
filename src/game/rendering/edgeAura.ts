/**
 * Draws the living edges of the highway from a song's DNA and the run's vitals.
 *
 * Rules that keep it out of the way:
 *   - everything stays OUTSIDE the lanes and is painted under beat lines and notes
 *   - patterns are anchored to song time, so they travel at exactly note speed
 *   - signals ease in over seconds; nothing strobes or pops
 *
 * Mobile budget: ~40 rows per side, plain strokes and fills, gradients and
 * sprites cached by colour, no shadowBlur or filters, nothing allocated per row.
 */
import { StemId, SPATIAL_STEM_ORDER } from '../types';
import { HighwayGeometry } from './geometry';
import { Gene, HighwayDna, Rgb, SongDna, STEM_EDGE_COLORS } from './highwayDna';
import { IDLE_VITALS, Vitals } from './vitals';

type Surface = HTMLCanvasElement | OffscreenCanvas;
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const ROWS = 44;
const FAR_DEPTH = 0.04;
const TAU = Math.PI * 2;
const SIDES = [-1, 1] as const;
const MOTES_PER_SIDE = 14;
/** Signals that ease toward their target (lock bits are smoothed per stem instead). */
const EASED = (Object.keys(IDLE_VITALS) as (keyof Vitals)[]).filter((k) => k !== 'locked');

/**
 * A damped wave running along one edge. Hits pluck it at the judgment line and
 * the wave travels toward the horizon, reflecting and interfering on the way.
 */
export class EdgeRipple {
  readonly u = new Float32Array(ROWS);
  private v = new Float32Array(ROWS);
  private carry = 0;
  energy = 0;

  pluck(row: number, amount: number): void {
    const i = Math.max(2, Math.min(ROWS - 3, row));
    this.v[i - 1] += amount * 0.25;
    this.v[i] += amount * 0.5;
    this.v[i + 1] += amount * 0.25;
    this.energy = Math.max(this.energy, Math.abs(amount));
  }

  clear(): void {
    this.u.fill(0);
    this.v.fill(0);
    this.energy = 0;
  }

  step(dt: number): void {
    if (this.energy === 0) return;
    this.carry = Math.min(4, this.carry + dt * 60);
    const u = this.u;
    const v = this.v;
    while (this.carry >= 1) {
      this.carry -= 1;
      for (let i = 1; i < ROWS - 1; i++) {
        v[i] = (v[i] + (u[i - 1] + u[i + 1] - 2 * u[i]) * 0.42 - u[i] * 0.012) * 0.95;
      }
      for (let i = 1; i < ROWS - 1; i++) u[i] += v[i];
      // Open far end: the wave leaves instead of bouncing forever.
      u[0] = u[1] * 0.6;
      u[ROWS - 1] = u[ROWS - 2] * 0.8;
    }
    let energy = 0;
    for (let i = 0; i < ROWS; i++) energy = Math.max(energy, Math.abs(u[i]), Math.abs(v[i]));
    this.energy = energy;
    if (energy < 0.01) this.clear();
  }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Stable noise for a grid cell, so fraying scrolls with the song. */
function cellNoise(n: number): number {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

/** How strongly a gene shows for these signals. */
export function geneStrength(gene: Gene, vitals: Vitals): number {
  const live = smoothstep(gene.threshold, gene.threshold + 0.6, vitals[gene.driver]);
  return gene.legacy + (1 - gene.legacy) * live;
}

export interface EdgeFrame {
  songTime: number;
  lookahead: number;
  /** Seconds of free-running animation (frozen when motion is off). */
  clock: number;
  pulse: number;
  /** 0..1 fade used while the highway is muted or on the title screen. */
  presence: number;
  motion: boolean;
}

export class EdgeAura {
  private song: SongDna | null = null;
  private vitals: Vitals = IDLE_VITALS;
  private shown: Vitals = { ...IDLE_VITALS };
  private lockMix = new Float32Array(SPATIAL_STEM_ORDER.length);
  private appear = 0;
  private stem: StemId | null = null;
  private readonly left = new EdgeRipple();
  private readonly right = new EdgeRipple();

  // Row geometry, rebuilt only when the highway is resized.
  private geom: HighwayGeometry | null = null;
  private y = new Float32Array(ROWS);
  private half = new Float32Array(ROWS);
  private scale = new Float32Array(ROWS);
  private rem = new Float32Array(ROWS);
  private beat = new Float32Array(ROWS);
  private judgeRow = ROWS - 8;
  private unit = 1;
  /** Radial offset of the gene being drawn. */
  private lift = 0;

  private fades = new Map<string, CanvasGradient>();
  private dots = new Map<string, Surface>();

  constructor(private createSurface: (w: number, h: number) => Surface) {}

  setSong(song: SongDna | null): void {
    this.song = song;
    this.appear = 0;
  }

  setVitals(vitals: Vitals): void {
    this.vitals = vitals;
  }

  hit(lane: number, laneCount: number, isChord: boolean): void {
    const right = (lane + 0.5) / Math.max(1, laneCount);
    const amount = isChord ? 2 : 1.5;
    this.left.pluck(this.judgeRow, amount * (1 - right));
    this.right.pluck(this.judgeRow, amount * right);
  }

  miss(): void {
    this.left.pluck(this.judgeRow - 3, -1.2);
    this.right.pluck(this.judgeRow - 3, -1.2);
  }

  /** True while a wave is travelling or a new highway is still fading in. */
  get busy(): boolean {
    return (this.song !== null && this.appear < 1) || this.left.energy > 0 || this.right.energy > 0;
  }

  update(dt: number, stem: StemId, motion: boolean): void {
    if (stem !== this.stem) {
      this.stem = stem;
      this.appear = 0;
    }
    this.appear = Math.min(1, this.appear + dt * 1.4);
    const target = this.vitals;
    const shown = this.shown;
    for (const key of EASED) {
      // Quick to rise, slow to leave: a single slip never blanks the highway.
      const rate = key === 'scar' ? 8 : target[key] > shown[key] ? 1.8 : 0.8;
      shown[key] += (target[key] - shown[key]) * (1 - Math.exp(-dt * rate));
    }
    for (let i = 0; i < this.lockMix.length; i++) {
      const on = (target.locked >> i) & 1;
      this.lockMix[i] += (on - this.lockMix[i]) * (1 - Math.exp(-dt * 2));
    }
    if (motion) {
      this.left.step(dt);
      this.right.step(dt);
    } else {
      this.left.clear();
      this.right.clear();
    }
  }

  private ensureRows(g: HighwayGeometry): void {
    if (this.geom === g) return;
    this.geom = g;
    this.fades.clear();
    this.unit = Math.max(0.6, Math.min(1.25, g.unitScale * 1.15));
    const q = g.perspectiveRatio;
    let judge = ROWS - 1;
    for (let i = 0; i < ROWS; i++) {
      const depth = FAR_DEPTH + (i / (ROWS - 1)) * (g.bottomDepth - FAR_DEPTH);
      this.y[i] = g.topY + depth * g.depthSpan;
      this.half[i] = g.topHalfW + depth * g.halfWDiff;
      this.scale[i] = 0.35 + 0.65 * Math.min(1.1, this.half[i] * g.invJudgeHalfW);
      // Inverse of projectTimeToDepth: how far ahead (in lookaheads) this row is.
      this.rem[i] = (1 - depth) / (depth * (q - 1) + 1);
      if (depth >= 1 && judge === ROWS - 1) judge = i;
    }
    this.judgeRow = judge;
  }

  /** Screen x of the edge at a row, pushed out by `offset` reference pixels. */
  private x(g: HighwayGeometry, side: -1 | 1, i: number, offset: number): number {
    const ripple = side < 0 ? this.left : this.right;
    const wave = Math.max(-0.2, Math.min(1.8, ripple.u[i])) * 6;
    return g.centerX + side * (this.half[i] + (offset + this.lift + wave) * this.scale[i] * this.unit);
  }

  /** Adds both outer rails (bending with the ripple) to the current path. */
  traceRails(ctx: Ctx, g: HighwayGeometry): void {
    this.ensureRows(g);
    for (const side of SIDES) {
      ctx.moveTo(g.centerX + side * g.topHalfW, g.topY);
      for (let i = 0; i < ROWS; i++) ctx.lineTo(this.x(g, side, i, 0), this.y[i]);
    }
  }

  /** Vertical fade into the horizon, one gradient per colour. */
  private fade(ctx: Ctx, g: HighwayGeometry, c: Rgb): CanvasGradient {
    const key = `${c[0]},${c[1]},${c[2]}`;
    let grad = this.fades.get(key);
    if (!grad) {
      grad = ctx.createLinearGradient(0, g.topY, 0, g.topY + g.depthSpan * 0.34);
      grad.addColorStop(0, `rgba(${key},0)`);
      grad.addColorStop(1, `rgba(${key},1)`);
      this.fades.set(key, grad);
    }
    return grad;
  }

  private dot(c: Rgb): Surface {
    const key = `${c[0]},${c[1]},${c[2]}`;
    let s = this.dots.get(key);
    if (s) return s;
    s = this.createSurface(48, 48);
    const sctx = s.getContext('2d') as Ctx | null;
    if (sctx) {
      const grad = sctx.createRadialGradient(24, 24, 0, 24, 24, 24);
      grad.addColorStop(0, `rgba(255,255,255,0.95)`);
      grad.addColorStop(0.22, `rgba(${key},0.85)`);
      grad.addColorStop(1, `rgba(${key},0)`);
      sctx.fillStyle = grad;
      sctx.fillRect(0, 0, 48, 48);
    }
    this.dots.set(key, s);
    return s;
  }

  /** Wide, soft light in the air around the highway, drawn before the edge detail. */
  draw(ctx: Ctx, g: HighwayGeometry, stem: StemId, frame: EdgeFrame): void {
    const dna = this.song?.stems[stem];
    if (!dna) return;
    this.ensureRows(g);
    const v = this.shown;
    const t = frame.songTime;
    const intensity = this.song!.intensity;
    const surge = intensity[Math.max(0, Math.min(intensity.length - 1, Math.floor(t)))] ?? 0;
    for (let i = 0; i < ROWS; i++) {
      this.beat[i] = (t + this.rem[i] * frame.lookahead - dna.firstBeat) / dna.beatSec;
    }

    let total = 0;
    for (const gene of dna.genes) total += geneStrength(gene, v);
    // Four fully grown genes already make a rich highway.
    const richness = Math.min(1, total / 4);
    const master = frame.presence * this.appear;
    if (master <= 0.01) return;
    const breathe = 0.75 + 0.25 * surge + 0.08 * frame.pulse;

    ctx.lineJoin = 'round';
    this.drawAir(ctx, g, dna, richness, master * breathe);
    this.drawRailStyle(ctx, g, dna, richness, master * breathe);

    for (let n = 0; n < dna.genes.length; n++) {
      const gene = dna.genes[n];
      const strength = geneStrength(gene, v);
      if (strength < 0.02) continue;
      const own = gene.tone === 1 ? dna.second : dna.accent;
      // A locked stem lends its colour to one of the genes: the band, braided in.
      let lockStem = -1;
      for (let s = 0; s < SPATIAL_STEM_ORDER.length; s++) {
        if (SPATIAL_STEM_ORDER[s] !== stem && this.lockMix[s] > 0.02 && s % dna.genes.length === n) {
          lockStem = s;
        }
      }
      const mix = lockStem < 0 ? 0 : this.lockMix[lockStem];
      const alpha = Math.min(1, strength * gene.weight * master * breathe * (1 - 0.35 * v.scar));
      this.lift = gene.lift;
      if (mix < 0.98) this.drawGene(ctx, g, gene, own, strength, alpha * (1 - mix), frame);
      if (mix > 0.02) {
        const color = STEM_EDGE_COLORS[SPATIAL_STEM_ORDER[lockStem]];
        this.drawGene(ctx, g, gene, color, strength, alpha * mix, frame);
      }
    }
    this.lift = 0;
    ctx.globalAlpha = 1;
    ctx.lineJoin = 'miter';
  }

  /** The edge itself changes how it is built, in proportion to what has grown. */
  private drawRailStyle(
    ctx: Ctx,
    g: HighwayGeometry,
    dna: HighwayDna,
    richness: number,
    master: number
  ): void {
    if (richness <= 0.03) return;
    const alpha = Math.min(1, richness * 1.2) * master;
    if (dna.rail === 'double') {
      // A second rail splits away from the first.
      ctx.strokeStyle = this.fade(ctx, g, dna.second);
      ctx.lineWidth = Math.max(1, 1.5 * this.unit);
      ctx.globalAlpha = alpha * 0.85;
      for (const side of SIDES) this.filament(ctx, g, side, () => 2 + 5 * richness);
      return;
    }
    ctx.fillStyle = this.fade(ctx, g, dna.accent);
    ctx.globalAlpha = alpha * (dna.rail === 'bars' ? 0.65 : 0.45);
    for (const side of SIDES) {
      ctx.beginPath();
      if (dna.rail === 'bars') {
        // Thick blocks on every other beat, like a painted kerb.
        for (let i = 0; i < ROWS - 1; i++) {
          if (((Math.floor(this.beat[i]) % 2) + 2) % 2 === 1) continue;
          ctx.moveTo(this.x(g, side, i, 0), this.y[i]);
          ctx.lineTo(this.x(g, side, i + 1, 0), this.y[i + 1]);
          ctx.lineTo(this.x(g, side, i + 1, 7 * richness), this.y[i + 1]);
          ctx.lineTo(this.x(g, side, i, 7 * richness), this.y[i]);
        }
      } else {
        // The rail swells once per bar.
        for (let i = 0; i < ROWS; i++) ctx.lineTo(this.x(g, side, i, 0), this.y[i]);
        for (let i = ROWS - 1; i >= 0; i--) {
          const bar = this.beat[i] / 4 - Math.floor(this.beat[i] / 4);
          ctx.lineTo(this.x(g, side, i, 1 + 9 * richness * (1 - bar) * (1 - bar)), this.y[i]);
        }
      }
      ctx.fill();
    }
  }

  private drawAir(ctx: Ctx, g: HighwayGeometry, dna: HighwayDna, richness: number, master: number): void {
    if (richness <= 0.01) return;
    const v = this.shown;
    // The horizon warms toward the song's second colour.
    const bloom = Math.min(g.w * 1.3, g.judgeHalfW * (1.6 + 1.6 * v.depth + richness));
    const horizon = g.topY + g.depthSpan * 0.06;
    ctx.globalAlpha = 0.3 * richness * master;
    ctx.drawImage(this.dot(dna.second), g.centerX - bloom / 2, horizon - bloom * 0.22, bloom, bloom * 0.44);

    // Three nested ribbons read as a soft falloff without any blur.
    const widths = [7, 17, 34];
    for (let layer = 0; layer < widths.length; layer++) {
      const width = widths[layer] * (0.5 + 0.8 * richness);
      ctx.globalAlpha = 0.085 * richness * master;
      ctx.fillStyle = this.fade(ctx, g, layer === 2 ? dna.second : dna.accent);
      for (const side of SIDES) {
        // Rushing favours the left, dragging the right.
        const tilt = 1 + side * v.lean * 0.35;
        ctx.beginPath();
        for (let i = 0; i < ROWS; i++) ctx.lineTo(this.x(g, side, i, 0), this.y[i]);
        for (let i = ROWS - 1; i >= 0; i--) ctx.lineTo(this.x(g, side, i, width * tilt), this.y[i]);
        ctx.fill();
      }
    }
  }

  private wave(gene: Gene, i: number, side: number, bend: number): number {
    const p = this.beat[i] * gene.freq + gene.phase + (side > 0 ? 0.13 : 0);
    return Math.sin(p * TAU) + bend * 0.6 * Math.sin(p * gene.harmonic * TAU);
  }

  /** Strokes one filament; recent misses fray it into gaps. */
  private filament(
    ctx: Ctx,
    g: HighwayGeometry,
    side: -1 | 1,
    offset: (i: number) => number
  ): void {
    const scar = this.shown.scar;
    let pen = false;
    ctx.beginPath();
    for (let i = 0; i < ROWS; i++) {
      if (scar > 0.08 && cellNoise(Math.floor(this.beat[i] * 6) + side) < scar * 0.55) {
        pen = false;
        continue;
      }
      const x = this.x(g, side, i, offset(i));
      if (pen) ctx.lineTo(x, this.y[i]);
      else ctx.moveTo(x, this.y[i]);
      pen = true;
    }
    ctx.stroke();
  }

  /** Visits every point where the musical grid (`per` marks a beat) crosses an edge. */
  private marks(per: number, visit: (row: number, cell: number) => void): void {
    let previous = Math.floor(this.beat[0] * per);
    for (let i = 1; i < ROWS; i++) {
      const cell = Math.floor(this.beat[i] * per);
      if (cell !== previous) visit(i, previous);
      previous = cell;
    }
  }

  private drawGene(
    ctx: Ctx,
    g: HighwayGeometry,
    gene: Gene,
    color: Rgb,
    strength: number,
    alpha: number,
    frame: EdgeFrame
  ): void {
    const v = this.shown;
    const bend = v[gene.partner];
    const reach = gene.reach * (0.6 + 0.4 * strength) * (0.5 + 0.5 * gene.weight);
    const paint = this.fade(ctx, g, color);
    const u = this.unit;
    ctx.strokeStyle = paint;
    ctx.fillStyle = paint;
    ctx.lineWidth = Math.max(1, 1.7 * u * gene.weight);

    switch (gene.kind) {
      case 'braid':
        ctx.globalAlpha = alpha * 0.75;
        for (const side of SIDES) {
          for (const flip of SIDES) {
            this.filament(ctx, g, side, (i) => (8 + flip * 4.5 * this.wave(gene, i, side, bend)) * reach);
          }
        }
        break;
      case 'veil':
        ctx.globalAlpha = alpha * 0.24;
        for (const side of SIDES) {
          ctx.beginPath();
          for (let i = 0; i < ROWS; i++) ctx.lineTo(this.x(g, side, i, 1), this.y[i]);
          for (let i = ROWS - 1; i >= 0; i--) {
            const w = this.wave(gene, i, side, bend);
            ctx.lineTo(this.x(g, side, i, (17 + 11 * w) * reach), this.y[i]);
          }
          ctx.fill();
        }
        break;
      case 'echo': {
        const count = 1 + Math.round(bend * 2);
        ctx.lineWidth = Math.max(0.8, 1.2 * u);
        for (let k = 1; k <= count; k++) {
          ctx.globalAlpha = (alpha * 0.6) / k;
          for (const side of SIDES) {
            this.filament(ctx, g, side, (i) => k * 7 * reach + 1.6 * k * this.wave(gene, i, side, 0));
          }
        }
        break;
      }
      case 'shard': {
        ctx.globalAlpha = alpha * 0.7;
        ctx.lineWidth = Math.max(0.9, 1.3 * u);
        for (const side of SIDES) {
          this.filament(ctx, g, side, (i) => {
            const p = this.beat[i] * gene.freq * 2 + gene.phase;
            const tri = Math.abs((p - Math.floor(p)) * 2 - 1);
            const jag = cellNoise(Math.floor(p) + side * 7) * (0.4 + bend);
            return (4 + tri * jag * 15) * reach;
          });
        }
        break;
      }
      case 'seam': {
        // Lit stretches in the edge itself, a beat-length at a time.
        ctx.globalAlpha = alpha * 0.6;
        const per = gene.freq >= 1 ? 1 : 0.5;
        for (const side of SIDES) {
          ctx.beginPath();
          for (let i = 0; i < ROWS - 1; i++) {
            const cycle = this.beat[i] * per + gene.phase;
            if (cycle - Math.floor(cycle) > 0.35 + 0.4 * bend) continue;
            ctx.moveTo(this.x(g, side, i, 1.5), this.y[i]);
            ctx.lineTo(this.x(g, side, i + 1, 1.5), this.y[i + 1]);
            ctx.lineTo(this.x(g, side, i + 1, 1.5 + 4 * reach), this.y[i + 1]);
            ctx.lineTo(this.x(g, side, i, 1.5 + 4 * reach), this.y[i]);
          }
          ctx.fill();
        }
        break;
      }
      case 'rungs':
        ctx.globalAlpha = alpha * 0.8;
        ctx.beginPath();
        this.marks(bend > 0.55 ? 4 : 2, (i, cell) => {
          const long = ((cell % 4) + 4) % 4 === 0 ? 1.8 : 1;
          for (const side of SIDES) {
            const out = (6 + 4 * this.wave(gene, i, side, bend)) * reach * long;
            ctx.moveTo(this.x(g, side, i, 3), this.y[i]);
            ctx.lineTo(this.x(g, side, i, 5 + Math.abs(out)), this.y[i] - out * 0.35 * this.scale[i]);
          }
        });
        ctx.stroke();
        break;
      case 'beads': {
        const sprite = this.dot(color);
        this.marks(gene.freq >= 0.75 ? 2 : 1, (i) => {
          ctx.globalAlpha = alpha * Math.min(1, i / 9);
          for (const side of SIDES) {
            const size = (8 + 5 * bend) * this.scale[i] * u;
            const x = this.x(g, side, i, (7 + 3.5 * this.wave(gene, i, side, bend)) * reach);
            ctx.drawImage(sprite, x - size / 2, this.y[i] - size / 2, size, size);
          }
        });
        break;
      }
      case 'motes': {
        const sprite = this.dot(color);
        for (const side of SIDES) {
          for (let k = 0; k < MOTES_PER_SIDE; k++) {
            const life = (frame.clock * (0.16 + 0.12 * cellNoise(k + 3)) + k * 0.618 + gene.phase) % 1;
            const row = 6 + Math.floor(((k * 0.381 + (side > 0 ? 0.19 : 0)) % 1) * (ROWS - 9));
            const size = (5 + 4 * cellNoise(k)) * this.scale[row] * u;
            const x = this.x(g, side, row, 3 + life * (20 + 22 * bend) * reach);
            const y = this.y[row] - life * 26 * this.scale[row] * u;
            ctx.globalAlpha = alpha * Math.sin(life * Math.PI);
            ctx.drawImage(sprite, x - size / 2, y - size / 2, size, size);
          }
        }
        break;
      }
    }
  }
}
