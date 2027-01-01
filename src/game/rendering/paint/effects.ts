/**
 * Short-lived feedback on the lanes: press glow, receptor pop, hit ripples,
 * sparks and the timing call-out. Everything is pooled; nothing allocates per hit.
 */
import type { StemId } from '../../types';
import { judge } from '../../scoring/scorer';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { laneRgba, whiteRgba } from '../palette';
import { AnyCanvasCtx } from './canvas';
import { drumHeadPath } from './drumShape';
import { emptyReceptorShape, receptorPath } from './receptorFace';

interface Particle {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  lane: number;
  isWhite: boolean;
  /** Drawn as a streak along its flight instead of a square chip. */
  streak: boolean;
}

interface HitRipple {
  active: boolean;
  lane: number;
  life: number;
  maxLife: number;
}

const CUE_STYLE = {
  pocket: { label: 'POCKET', color: '#FFD86B', size: 15 },
  tight: { label: 'TIGHT', color: '#63D9C9', size: 13 },
  early: { label: 'EARLY', color: '#7BA7FF', size: 12 },
  late: { label: 'LATE', color: '#E89A6A', size: 12 },
  miss: { label: 'MISS', color: '#FF6A5C', size: 14 },
} as const;

interface TimingCue {
  active: boolean;
  grade: keyof typeof CUE_STYLE;
  normOffset: number; // -1..1 clamped ratio of hit window
  life: number;
  maxLife: number;
}

const MAX_PARTICLES = 96;
const MAX_RIPPLES = 16;
const TIMING_WINDOW_REF_SEC = 0.101;

export class LaneEffects {
  /** Per-lane light left over from a hit or a running sustain, 0..1. */
  readonly laneGlow = new Float32Array(5);
  /** Per-lane receptor bounce after a hit, 0..1. */
  readonly receptorPop = new Float32Array(5);

  private particles: Particle[] = [];
  private ripples: HitRipple[] = [];
  private particleCursor = 0;
  private rippleCursor = 0;
  private activeParticleCount = 0;
  private activeRippleCount = 0;
  private rippleShape = emptyReceptorShape();
  private cue: TimingCue = {
    active: false,
    grade: 'pocket',
    normOffset: 0,
    life: 0,
    maxLife: 0.42,
  };

  constructor() {
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0,
        maxLife: 0.35,
        size: 3,
        lane: 0,
        isWhite: false,
        streak: false,
      });
    }
    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.ripples.push({ active: false, lane: 0, life: 0, maxLife: 0.28 });
    }
  }

  /** Something is still in flight (lane glow and pop are reported by `settled`). */
  get busy(): boolean {
    return this.activeParticleCount > 0 || this.activeRippleCount > 0 || this.cue.active;
  }

  /** Every lane's glow and pop has faded out. */
  get settled(): boolean {
    for (let i = 0; i < 5; i++) {
      if (this.laneGlow[i] > 0.005 || this.receptorPop[i] > 0.005) return false;
    }
    return true;
  }

  clear(): void {
    for (const p of this.particles) p.active = false;
    for (const r of this.ripples) r.active = false;
    this.activeParticleCount = 0;
    this.activeRippleCount = 0;
    this.laneGlow.fill(0);
    this.receptorPop.fill(0);
    this.cue.active = false;
  }

  /** Fades lane glow and receptor pop by one frame. */
  decay(dt: number): void {
    const glowDecay = Math.exp(-dt * 9.5);
    const popDecay = Math.exp(-dt * 15);
    for (let i = 0; i < 5; i++) {
      const glow = this.laneGlow[i] * glowDecay;
      this.laneGlow[i] = glow > 0.008 ? glow : 0;
      const pop = this.receptorPop[i] * popDecay;
      this.receptorPop[i] = pop > 0.008 ? pop : 0;
    }
  }

  /** Takes the next pooled particle, reusing the oldest when all are in flight. */
  private claimParticle(): Particle {
    const p = this.particles[this.particleCursor];
    this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
    if (!p.active) this.activeParticleCount++;
    p.active = true;
    p.life = 0;
    return p;
  }

  /** A struck note: lane flash, one ripple and a fan of sparks. */
  burst(lane: number, cx: number, cy: number): void {
    this.laneGlow[lane] = 1.0;
    this.receptorPop[lane] = 0.82;

    const ripple = this.ripples[this.rippleCursor];
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
    if (!ripple.active) this.activeRippleCount++;
    ripple.active = true;
    ripple.lane = lane;
    ripple.life = 0;
    ripple.maxLife = 0.26;

    const count = 6;
    for (let i = 0; i < count; i++) {
      const p = this.claimParticle();
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.5;
      const speed = 80 + Math.random() * 130;
      p.x = cx + (Math.random() - 0.5) * 26;
      p.y = cy;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed - 30;
      p.maxLife = 0.24 + Math.random() * 0.20;
      p.size = 2.4 + Math.random() * 2.2;
      p.lane = lane;
      p.isWhite = i % 3 === 0;
      p.streak = false;
    }
  }

  /** A thin spray off each end of a sustain's blade. */
  spray(g: HighwayGeometry, layout: LaneLayoutCache, lane: number): void {
    for (let side = -1; side <= 1; side += 2) {
      const p = this.claimParticle();
      p.x = layout.judgeCenters[lane] + side * layout.judgeLaneW * (0.3 + Math.random() * 0.16);
      p.y = g.judgeY;
      p.vx = side * (60 + Math.random() * 150) * Math.max(0.6, g.unitScale);
      p.vy = -(60 + Math.random() * 190) * Math.max(0.6, g.unitScale);
      p.maxLife = 0.2 + Math.random() * 0.18;
      p.size = 3.2 + Math.random() * 2.4;
      p.lane = lane;
      p.isWhite = Math.random() < 0.4;
      p.streak = true;
    }
  }

  /**
   * Queues the judgement call-out (Pocket / Tight / Early / Late / Miss).
   * Returns false, showing nothing, for a hit outside the timing window.
   */
  showTiming(deltaSec: number, isMiss: boolean): boolean {
    if (!isMiss && Math.abs(deltaSec) > TIMING_WINDOW_REF_SEC + 0.001) return false;
    const cue = this.cue;
    cue.active = true;
    cue.grade = isMiss ? 'miss' : judge(deltaSec);
    const rawNorm = isMiss ? 0 : deltaSec / TIMING_WINDOW_REF_SEC;
    cue.normOffset = Math.max(-1, Math.min(1, rawNorm));
    cue.life = 0;
    cue.maxLife = 0.40;
    return true;
  }

  /** Ages and draws everything in flight. */
  draw(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    part: StemId,
    dt: number
  ): void {
    this.drawRipples(ctx, g, layout, part, dt);
    this.drawParticles(ctx, part, dt);
    this.drawTimingCue(ctx, g, dt);
  }

  /** Ripples expand out of each receptor with a cubic ease-out pop. */
  private drawRipples(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    part: StemId,
    dt: number
  ): void {
    if (this.activeRippleCount === 0) return;
    const baseBackY = g.receptorBackY;
    const baseFrontY = g.receptorFrontY;
    const receptorDy = Math.max(1, baseFrontY - baseBackY);
    const backHalfW = layout.receptorBackHalfW;
    const frontHalfW = layout.receptorFrontHalfW;
    const u = g.unitScale;

    for (let i = 0; i < MAX_RIPPLES; i++) {
      const r = this.ripples[i];
      if (!r.active) continue;
      r.life += dt;
      if (r.life >= r.maxLife) {
        r.active = false;
        this.activeRippleCount--;
        continue;
      }
      const p = r.life / r.maxLife;
      const inv = 1 - p;
      const eased = 1 - inv * inv * inv;
      const backCx = layout.receptorBackCx[r.lane] ?? g.centerX;
      const frontCx = layout.receptorFrontCx[r.lane] ?? g.centerX;
      const laneSlope = (frontCx - backCx) / receptorDy;

      const backY = baseBackY - eased * 6.5 * u;
      const frontY = baseFrontY + eased * 8.0 * u;
      const rBackCx = backCx + laneSlope * (backY - baseBackY);
      const rFrontCx = frontCx + laneSlope * (frontY - baseFrontY);
      const rBackHalfW = backHalfW * (1 + eased * 0.48);
      const rFrontHalfW = frontHalfW * (1 + eased * 0.52);

      const shape = this.rippleShape;
      shape.backCx = rBackCx;
      shape.frontCx = rFrontCx;
      shape.backHalfW = rBackHalfW;
      shape.frontHalfW = rFrontHalfW;
      shape.backY = backY;
      shape.frontY = frontY;
      receptorPath(ctx, part, shape);
      ctx.strokeStyle = laneRgba(r.lane, inv * inv * 0.85);
      ctx.lineWidth = Math.max(1.0, 3.0 * inv * u);
      ctx.stroke();

      // Impact: the judgement line itself flares in the struck lane.
      const half = layout.judgeLaneW * (0.3 + 0.18 * eased);
      const cx = layout.judgeCenters[r.lane] ?? g.centerX;
      const thick = (2 + 7 * inv) * u;
      ctx.globalCompositeOperation = 'lighter';
      if (part === 'drums') {
        // A struck head: a round flash that closes in as it fades.
        drumHeadPath(ctx, cx, g.judgeY, half, thick * 1.8);
        ctx.fillStyle = laneRgba(r.lane, inv * 0.6);
        ctx.fill();
        drumHeadPath(ctx, cx, g.judgeY, half * 0.5, thick * 0.8);
        ctx.fillStyle = whiteRgba(inv * inv * 0.8);
        ctx.fill();
      } else {
        ctx.fillStyle = laneRgba(r.lane, inv * 0.7);
        ctx.fillRect(cx - half, g.judgeY - thick, half * 2, thick * 2);
        ctx.fillStyle = whiteRgba(inv * inv);
        ctx.fillRect(cx - half, g.judgeY - thick * 0.25, half * 2, thick * 0.5);
      }
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  private drawParticles(ctx: AnyCanvasCtx, part: StemId, dt: number): void {
    if (this.activeParticleCount === 0) return;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        this.activeParticleCount--;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 320 * dt;
      const inv = 1 - p.life / p.maxLife;
      const alpha = inv * inv;
      ctx.fillStyle = p.isWhite ? whiteRgba(alpha) : laneRgba(p.lane, alpha);
      const size = p.size * (0.55 + 0.45 * inv);
      if (p.streak) {
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.045, p.y - p.vy * 0.045);
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = Math.max(1, size * 0.45);
        ctx.stroke();
        continue;
      }
      const half = size * 0.5;
      if (part === 'drums') {
        drumHeadPath(ctx, p.x, p.y, half, half);
        ctx.fill();
        continue;
      }
      ctx.fillRect(p.x - half, p.y - half, size, size);
    }
  }

  /** Judgement call-out just above the judgment line. */
  private drawTimingCue(ctx: AnyCanvasCtx, g: HighwayGeometry, dt: number): void {
    const cue = this.cue;
    if (!cue.active) return;
    cue.life += dt;
    if (cue.life >= cue.maxLife) {
      cue.active = false;
      return;
    }
    const p = cue.life / cue.maxLife;
    const inv = 1 - p;
    const eased = 1 - inv * inv * inv;
    const fade = p < 0.08 ? p / 0.08 : p < 0.6 ? 1 : inv / 0.4;
    const baseY = g.receptorBackY - 30 - eased * 10;
    const trackHalfW = Math.min(48, g.judgeHalfW * 0.24);
    const style = CUE_STYLE[cue.grade];

    ctx.globalAlpha = fade * 0.94;
    if (cue.grade !== 'miss') {
      // Offset bar: early sits left of centre, late sits right.
      ctx.fillStyle = 'rgba(244, 242, 237, 0.22)';
      ctx.fillRect(g.centerX - trackHalfW, baseY + 8, trackHalfW * 2, 1.5);
      ctx.fillStyle = 'rgba(244, 242, 237, 0.55)';
      ctx.fillRect(g.centerX - 0.75, baseY + 5, 1.5, 7);
      ctx.fillStyle = style.color;
      ctx.fillRect(g.centerX + cue.normOffset * trackHalfW - 2, baseY + 4, 4, 9);
    }
    ctx.font = `700 ${style.size}px "IBM Plex Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(7, 9, 12, 0.85)';
    ctx.strokeText(style.label, g.centerX, baseY + 1);
    ctx.fillStyle = style.color;
    ctx.fillText(style.label, g.centerX, baseY + 1);
    ctx.globalAlpha = 1;
  }
}
