import { getEffectiveLane, getLookaheadSec, projectTimeToDepth } from '../engine';
import { GamePhase, LANE_KEYS_4, LANE_KEYS_5, LaneCount, StemId } from '../types';
import {
  HighwayGeometry,
  LaneLayoutCache,
  computeGeometry,
  computeLaneLayout,
  depthToY,
  halfWidthAtDepth,
} from './geometry';
import {
  HOLD_RIBBON_MISSED,
  LANE_PALETTE,
  MISSED_PALETTE,
  chordMissedRgba,
  darkRgba,
  laneRgba,
  redRailRgba,
  stageDimRgba,
  whiteRgba,
} from './palette';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED, RenderFrameSnapshot } from './protocol';
import { SongRenderIndex, StemRenderIndex, lowerBound } from './sceneBuilder';

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type AnyCanvasCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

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
}

interface HitRipple {
  active: boolean;
  lane: number;
  life: number;
  maxLife: number;
}

interface VisibleNoteSlot {
  noteIdx: number;
  centerDepth: number;
  frontDepth: number;
  backDepth: number;
  status: number;
  effLane: number;
}

interface LaneGlowLayer {
  canvas: AnyCanvas;
  x: number;
  y: number;
  w: number;
  h: number;
}

const MAX_PARTICLES = 96;
const MAX_RIPPLES = 16;
const MAX_VISIBLE_NOTES = 256;

const DEFAULT_EMPTY_STATUS = new Uint8Array(0);

function createFallbackSurface(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
  }
  const c = document.createElement('canvas');
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

function get2dCtx(canvas: AnyCanvas, alpha = true): AnyCanvasCtx | null {
  return canvas.getContext('2d', { alpha }) as AnyCanvasCtx | null;
}

function trapezoidQuadPath(
  ctx: AnyCanvasCtx,
  topLeftX: number,
  topRightX: number,
  topY: number,
  bottomLeftX: number,
  bottomRightX: number,
  bottomY: number
): void {
  ctx.beginPath();
  ctx.moveTo(topLeftX, topY);
  ctx.lineTo(topRightX, topY);
  ctx.lineTo(bottomRightX, bottomY);
  ctx.lineTo(bottomLeftX, bottomY);
  ctx.closePath();
}

/**
 * Pure, DOM-free Canvas2D / OffscreenCanvas highway renderer.
 * Runs identically inside a Dedicated Web Worker (OffscreenCanvas) or on the main thread.
 * Eliminates per-frame gradient creation, string parsing, full-song scans, and heap churn.
 */
export class HighwayPainter {
  private ctx: AnyCanvasCtx;
  private createSurface: (w: number, h: number) => AnyCanvas;

  private geom: HighwayGeometry;
  private layouts: Record<LaneCount, LaneLayoutCache>;

  // Cached static layers rebuilt ONLY on resize / laneCount change
  private staticCanvas: AnyCanvas | null = null;
  private staticLaneCount: number = 0;
  private staticDirty = true;
  private laneGlowLayers: LaneGlowLayer[] = [];
  private glowDirty = true;

  // Normalized 0..1 vertical cap gradients (zero createLinearGradient per frame!)
  private laneCapGradients: CanvasGradient[] = [];
  private holdingCapGradient: CanvasGradient | null = null;
  private missedCapGradient: CanvasGradient | null = null;

  // Cached horizon fade & outer rail gradients rebuilt only on resize
  private horizonMistGrad: CanvasGradient | null = null;
  private railGradNormal: CanvasGradient | null = null;
  private railGradDucked: CanvasGradient | null = null;
  private horizonMistBotY = 0;

  // Pre-allocated simulation & visibility pools
  private laneGlow = new Float32Array(5);
  private duckVisual = 0;
  private ambientOffset = 0;
  private particles: Particle[] = [];
  private ripples: HitRipple[] = [];
  private particleCursor = 0;
  private rippleCursor = 0;
  private activeParticleCount = 0;
  private activeRippleCount = 0;

  private visiblePool: VisibleNoteSlot[] = [];
  private visibleCount = 0;

  private songIndex: SongRenderIndex | null = null;
  private stemStatuses: Record<StemId, Uint8Array> = {
    drums: DEFAULT_EMPTY_STATUS,
    bass: DEFAULT_EMPTY_STATUS,
    guitar: DEFAULT_EMPTY_STATUS,
    piano: DEFAULT_EMPTY_STATUS,
    other: DEFAULT_EMPTY_STATUS,
  };

  // Remember latest snapshot so worker rAF can animate smoothly between main-thread updates
  private lastSnapshot: RenderFrameSnapshot = {
    phase: 'title',
    activeStem: 'drums',
    laneCount: 4,
    scrollSpeed: 0.8,
    songTime: 0,
    ducked: false,
    pressedMask: 0,
  };

  constructor(
    ctx: AnyCanvasCtx,
    width: number,
    height: number,
    dpr: number,
    createSurface: (w: number, h: number) => AnyCanvas = createFallbackSurface
  ) {
    this.ctx = ctx;
    this.createSurface = createSurface;
    this.geom = computeGeometry(width, height, dpr);
    this.layouts = {
      4: computeLaneLayout(this.geom, 4),
      5: computeLaneLayout(this.geom, 5),
    };

    this.initUnitGradients();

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
      });
    }
    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.ripples.push({
        active: false,
        lane: 0,
        life: 0,
        maxLife: 0.28,
      });
    }
    for (let i = 0; i < MAX_VISIBLE_NOTES; i++) {
      this.visiblePool.push({
        noteIdx: 0,
        centerDepth: 0,
        frontDepth: 0,
        backDepth: 0,
        status: 0,
        effLane: 0,
      });
    }

    this.applyCanvasSize();
  }

  private initUnitGradients(): void {
    const ctx = this.ctx;
    this.laneCapGradients = LANE_PALETTE.map((pal) => {
      const grad = ctx.createLinearGradient(0, 0, 0, 1);
      grad.addColorStop(0, pal.topHighlight);
      grad.addColorStop(0.55, pal.base);
      grad.addColorStop(1, pal.capBottom);
      return grad;
    });

    const holdGrad = ctx.createLinearGradient(0, 0, 0, 1);
    holdGrad.addColorStop(0, '#FFFFFF');
    holdGrad.addColorStop(0.55, '#F4F2ED');
    holdGrad.addColorStop(1, '#CFCBC2');
    this.holdingCapGradient = holdGrad;

    const missGrad = ctx.createLinearGradient(0, 0, 0, 1);
    missGrad.addColorStop(0, MISSED_PALETTE.topHighlight);
    missGrad.addColorStop(0.55, MISSED_PALETTE.base);
    missGrad.addColorStop(1, MISSED_PALETTE.capBottom);
    this.missedCapGradient = missGrad;
  }

  private applyCanvasSize(): void {
    const g = this.geom;
    const canvas = this.ctx.canvas;
    canvas.width = Math.max(1, Math.floor(g.w * g.dpr));
    canvas.height = Math.max(1, Math.floor(g.h * g.dpr));
    this.ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

    const ctx = this.ctx;
    const fadeEndY = g.topY + g.depthSpan * 0.28;
    this.horizonMistBotY = fadeEndY;

    const mist = ctx.createLinearGradient(0, Math.max(0, g.topY - 6), 0, fadeEndY);
    mist.addColorStop(0, '#0B0D10');
    mist.addColorStop(0.28, 'rgba(11, 13, 16, 0.88)');
    mist.addColorStop(0.65, 'rgba(11, 13, 16, 0.35)');
    mist.addColorStop(1, 'rgba(11, 13, 16, 0)');
    this.horizonMistGrad = mist;

    const railNormal = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    railNormal.addColorStop(0, 'rgba(244, 242, 237, 0)');
    railNormal.addColorStop(0.22, 'rgba(244, 242, 237, 0.28)');
    railNormal.addColorStop(1, 'rgba(244, 242, 237, 0.28)');
    this.railGradNormal = railNormal;

    const railDucked = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    railDucked.addColorStop(0, 'rgba(224, 90, 71, 0)');
    railDucked.addColorStop(0.22, 'rgba(224, 90, 71, 0.40)');
    railDucked.addColorStop(1, 'rgba(224, 90, 71, 0.40)');
    this.railGradDucked = railDucked;

    this.staticDirty = true;
    this.glowDirty = true;
  }

  resize(width: number, height: number, dpr: number): void {
    const safeDpr = Math.min(Math.max(1, dpr), 2);
    if (
      Math.abs(width - this.geom.w) < 0.5 &&
      Math.abs(height - this.geom.h) < 0.5 &&
      safeDpr === this.geom.dpr
    ) {
      return;
    }
    this.geom = computeGeometry(width, height, safeDpr);
    this.layouts = {
      4: computeLaneLayout(this.geom, 4),
      5: computeLaneLayout(this.geom, 5),
    };
    this.applyCanvasSize();
  }

  getGeometry(): HighwayGeometry {
    return this.geom;
  }

  setSongIndex(index: SongRenderIndex): void {
    this.songIndex = index;
    this.stemStatuses = {
      drums: new Uint8Array(index.stems.drums.count),
      bass: new Uint8Array(index.stems.bass.count),
      guitar: new Uint8Array(index.stems.guitar.count),
      piano: new Uint8Array(index.stems.piano.count),
      other: new Uint8Array(index.stems.other.count),
    };
  }

  applySnapshot(snapshot: RenderFrameSnapshot): void {
    this.lastSnapshot = snapshot;
    const statusArr = this.stemStatuses[snapshot.activeStem];
    if (snapshot.fullStatus && statusArr.length === snapshot.fullStatus.length) {
      statusArr.set(snapshot.fullStatus);
    } else if (snapshot.statusDeltas && snapshot.statusDeltas.length > 0) {
      const d = snapshot.statusDeltas;
      for (let i = 0; i < d.length; i += 2) {
        const idx = d[i];
        if (idx >= 0 && idx < statusArr.length) {
          statusArr[idx] = d[i + 1];
        }
      }
    }
  }

  spawnHitBurst(lane: number, laneCount: number, isChord: boolean): void {
    const g = this.geom;
    const layout = this.layouts[laneCount as LaneCount] ?? this.layouts[4];
    const cx = layout.judgeCenters[lane] ?? g.centerX;
    const cy = g.judgeY;

    this.laneGlow[lane] = 1.0;

    const ripple = this.ripples[this.rippleCursor];
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
    if (!ripple.active) this.activeRippleCount++;
    ripple.active = true;
    ripple.lane = lane;
    ripple.life = 0;
    ripple.maxLife = isChord ? 0.34 : 0.24;

    const count = isChord ? 12 : 7;
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      if (!p.active) this.activeParticleCount++;
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.6;
      const speed = 75 + Math.random() * (isChord ? 190 : 135);
      p.active = true;
      p.x = cx + (Math.random() - 0.5) * 28;
      p.y = cy;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed - 35;
      p.life = 0;
      p.maxLife = 0.26 + Math.random() * 0.22;
      p.size = 2.5 + Math.random() * (isChord ? 3.5 : 2.5);
      p.lane = lane;
      p.isWhite = i % 3 === 0;
    }
  }

  isIdle(phase: GamePhase = this.lastSnapshot.phase): boolean {
    if (phase !== 'paused' && phase !== 'ended') return false;
    if (this.activeParticleCount > 0 || this.activeRippleCount > 0) return false;
    const targetDuck = 0;
    if (Math.abs(this.duckVisual - targetDuck) > 0.005) return false;
    for (let i = 0; i < 5; i++) {
      if (this.laneGlow[i] > 0.005) return false;
    }
    return true;
  }

  private ensureStaticLayer(laneCount: LaneCount): void {
    if (!this.staticDirty && this.staticLaneCount === laneCount && this.staticCanvas) {
      return;
    }
    this.staticDirty = false;
    this.staticLaneCount = laneCount;

    const g = this.geom;
    const layout = this.layouts[laneCount];
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));

    if (!this.staticCanvas) {
      this.staticCanvas = this.createSurface(pw, ph);
    } else {
      this.staticCanvas.width = pw;
      this.staticCanvas.height = ph;
    }
    const bctx = get2dCtx(this.staticCanvas, false);
    if (!bctx) return;

    bctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

    // 1. Opaque studio stage backdrop + ambient radial wash
    bctx.fillStyle = '#0B0D10';
    bctx.fillRect(0, 0, g.w, g.h);

    const bgGrad = bctx.createRadialGradient(
      g.centerX,
      g.topY + g.depthSpan * 0.14,
      8,
      g.centerX,
      g.topY + g.depthSpan * 0.18,
      Math.max(g.w, g.h) * 0.62
    );
    bgGrad.addColorStop(0, 'rgba(229, 169, 60, 0.12)');
    bgGrad.addColorStop(0.36, 'rgba(56, 178, 172, 0.045)');
    bgGrad.addColorStop(1, 'rgba(11, 13, 16, 0)');
    bctx.fillStyle = bgGrad;
    bctx.fillRect(0, 0, g.w, g.h);

    // 2. Fretboard trapezoid slab — fades smoothly from transparent at far horizon
    trapezoidQuadPath(
      bctx,
      g.centerX - g.topHalfW,
      g.centerX + g.topHalfW,
      g.topY,
      g.centerX - g.bottomHalfW,
      g.centerX + g.bottomHalfW,
      g.bottomY
    );
    const deckGrad = bctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    deckGrad.addColorStop(0, 'rgba(18, 21, 27, 0)');
    deckGrad.addColorStop(0.22, '#13171F');
    deckGrad.addColorStop(0.55, '#161A22');
    deckGrad.addColorStop(1, '#101319');
    bctx.fillStyle = deckGrad;
    bctx.fill();

    // 3. Alternating lane depth strips (faded smoothly at top horizon)
    const stripGrad = bctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    stripGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    stripGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.018)');
    stripGrad.addColorStop(1, 'rgba(255, 255, 255, 0.018)');
    bctx.fillStyle = stripGrad;
    for (let i = 1; i < laneCount; i += 2) {
      trapezoidQuadPath(
        bctx,
        layout.topEdges[i],
        layout.topEdges[i + 1],
        g.topY,
        layout.botEdges[i],
        layout.botEdges[i + 1],
        g.bottomY
      );
      bctx.fill();
    }

    // 4. Lane divider hairlines (faded smoothly at top horizon, single batched path!)
    const dividerGrad = bctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    dividerGrad.addColorStop(0, 'rgba(244, 242, 237, 0)');
    dividerGrad.addColorStop(0.22, 'rgba(244, 242, 237, 0.08)');
    dividerGrad.addColorStop(1, 'rgba(244, 242, 237, 0.08)');
    bctx.beginPath();
    for (let i = 1; i < laneCount; i++) {
      bctx.moveTo(layout.topEdges[i], g.topY);
      bctx.lineTo(layout.botEdges[i], g.bottomY);
    }
    bctx.strokeStyle = dividerGrad;
    bctx.lineWidth = 1;
    bctx.stroke();
  }

  private ensureGlowLayers(laneCount: LaneCount): void {
    if (!this.glowDirty && this.laneGlowLayers.length === laneCount) return;
    this.glowDirty = false;
    this.laneGlowLayers = [];

    const g = this.geom;
    const layout = this.layouts[laneCount];
    const glowTopY = g.topY;
    const glowBotY = g.bottomY;
    const boxH = Math.max(1, Math.ceil(glowBotY - glowTopY));
    const judgeStop = Math.min(0.95, Math.max(0.4, (g.judgeY + 30 - glowTopY) / boxH));

    for (let i = 0; i < laneCount; i++) {
      const topL = layout.topEdges[i];
      const topR = layout.topEdges[i + 1];
      const botL = layout.botEdges[i];
      const botR = layout.botEdges[i + 1];

      const minX = Math.floor(Math.min(topL, botL));
      const maxX = Math.ceil(Math.max(topR, botR));
      const boxW = Math.max(1, maxX - minX);

      const surf = this.createSurface(Math.ceil(boxW * g.dpr), Math.ceil(boxH * g.dpr));
      const lctx = get2dCtx(surf, true);
      if (lctx) {
        lctx.setTransform(g.dpr, 0, 0, g.dpr, -minX * g.dpr, -glowTopY * g.dpr);
        trapezoidQuadPath(lctx, topL, topR, g.topY, botL, botR, g.bottomY);
        const colGrad = lctx.createLinearGradient(0, glowTopY, 0, glowBotY);
        colGrad.addColorStop(0, 'rgba(0,0,0,0)');
        colGrad.addColorStop(judgeStop * 0.55, laneRgba(i, 0.35));
        colGrad.addColorStop(judgeStop, laneRgba(i, 1.0));
        colGrad.addColorStop(1, laneRgba(i, 1.0));
        lctx.fillStyle = colGrad;
        lctx.fill();
      }
      this.laneGlowLayers.push({
        canvas: surf,
        x: minX,
        y: glowTopY,
        w: boxW,
        h: boxH,
      });
    }
  }

  render(dt: number, snapshotOverride?: RenderFrameSnapshot): void {
    const snap = snapshotOverride ?? this.lastSnapshot;
    if (snapshotOverride) {
      this.lastSnapshot = snapshotOverride;
    }

    const song = this.songIndex;
    const ctx = this.ctx;
    const g = this.geom;
    const laneCount = snap.laneCount;
    const layout = this.layouts[laneCount];
    const isTitle = snap.phase === 'title';
    const isDucked = snap.phase === 'playing' && snap.ducked;

    // Smooth diegetic ducking interpolation & hit glow decay
    const targetDuck = isDucked ? 1 : 0;
    this.duckVisual += (targetDuck - this.duckVisual) * Math.min(1, dt * 10);
    if (Math.abs(targetDuck - this.duckVisual) < 0.001) {
      this.duckVisual = targetDuck;
    }

    if (isTitle) {
      this.ambientOffset += dt * 0.65;
    }

    for (let i = 0; i < 5; i++) {
      const v = this.laneGlow[i] - dt * 4.5;
      this.laneGlow[i] = v > 0 ? v : 0;
    }

    // 1. Blit cached static backdrop + fretboard + lane dividers (1 drawImage, 0 gradients!)
    this.ensureStaticLayer(laneCount);
    this.ensureGlowLayers(laneCount);

    if (this.staticCanvas) {
      ctx.drawImage(this.staticCanvas, 0, 0, g.w, g.h);
    }

    // 2. Pre-baked lane press / hit glow overlays (0 gradients!)
    for (let i = 0; i < laneCount; i++) {
      const pressed = (snap.pressedMask & (1 << i)) !== 0;
      const glow = this.laneGlow[i];
      if (pressed || glow > 0.02) {
        const layer = this.laneGlowLayers[i];
        if (layer) {
          ctx.globalAlpha = pressed ? 0.19 : glow * 0.24;
          ctx.drawImage(layer.canvas, layer.x, layer.y, layer.w, layer.h);
        }
      }
    }
    ctx.globalAlpha = 1;

    // Outer edge rails — fade from 0 at horizon and shift warmer/dimmer when ducked
    ctx.beginPath();
    ctx.moveTo(g.centerX - g.topHalfW, g.topY);
    ctx.lineTo(g.centerX - g.bottomHalfW, g.bottomY);
    ctx.moveTo(g.centerX + g.topHalfW, g.topY);
    ctx.lineTo(g.centerX + g.bottomHalfW, g.bottomY);
    ctx.lineWidth = 2;
    if (this.duckVisual > 0.15 && this.railGradDucked) {
      ctx.globalAlpha = 0.72 + this.duckVisual * 0.28;
      ctx.strokeStyle = this.railGradDucked;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else if (this.railGradNormal) {
      ctx.globalAlpha = 1 - this.duckVisual * 0.65;
      ctx.strokeStyle = this.railGradNormal;
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      const railAlpha = 0.28 * (1 - this.duckVisual * 0.65);
      ctx.strokeStyle =
        this.duckVisual > 0.15
          ? redRailRgba(0.28 * this.duckVisual + 0.12)
          : whiteRgba(railAlpha);
      ctx.stroke();
    }

    // Subtle global stage dim when active stem is ducked
    if (this.duckVisual > 0.01) {
      ctx.fillStyle = stageDimRgba(0.38 * this.duckVisual);
      ctx.fillRect(0, 0, g.w, g.h);
    }

    if (!song) return;

    const lookahead = getLookaheadSec(snap.scrollSpeed) * g.lookaheadScale;
    const displaySongTime = isTitle ? this.ambientOffset % Math.max(0.5, song.duration) : snap.songTime;

    // 3. Beat / downbeat grid lines (binary search window!)
    this.drawGridLines(ctx, g, song, displaySongTime, lookahead);

    // 4. Judgment line + perspective receptors
    this.drawJudgmentLine(ctx, g, layout, laneCount, snap.pressedMask, this.duckVisual);

    // 5. Notes (O(log N + K) binary-search sliced holds -> chord bars -> 3D beveled pucks)
    const stemIdx = song.stems[snap.activeStem];
    const statusArr = isTitle ? DEFAULT_EMPTY_STATUS : this.stemStatuses[snap.activeStem];
    const stageAlpha = isTitle ? 0.42 : 1.0;
    const duckForNotes = isTitle ? 0.25 : this.duckVisual;
    this.drawNotes(
      ctx,
      g,
      stemIdx,
      statusArr,
      displaySongTime,
      lookahead,
      laneCount,
      song.nativeLaneCount,
      duckForNotes,
      stageAlpha,
      isTitle
    );

    // Soft top atmospheric mist veil so approaching beats/notes emerge smoothly from distance
    if (this.horizonMistGrad) {
      const mistStartY = Math.max(0, g.topY - 6);
      const mistH = this.horizonMistBotY - mistStartY;
      if (mistH > 1) {
        ctx.fillStyle = this.horizonMistGrad;
        ctx.fillRect(0, mistStartY, g.w, mistH);
      }
    }

    // 6. Pooled hit ripples & spark particles
    this.drawEffects(ctx, g, layout, dt);

    // 7. Key labels beneath receptors on desktop
    if (!g.isCompact) {
      this.drawKeyLabels(ctx, g, layout, laneCount, snap.pressedMask);
    }
  }

  private drawGridLines(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    song: SongRenderIndex,
    songTime: number,
    lookahead: number
  ): void {
    if (song.beatCount === 0) return;
    const q = g.perspectiveRatio;
    const minSearchTime = songTime - lookahead * 1.1;
    const maxSearchTime = songTime + lookahead * 1.05;
    let i = lowerBound(song.beats, minSearchTime, song.beatCount);

    for (; i < song.beatCount; i++) {
      const beatTime = song.beats[i];
      if (beatTime > maxSearchTime) break;

      const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
      if (depth <= 0.01) continue;
      if (depth > g.bottomDepth) continue;

      const y = depthToY(g, depth);
      const halfW = halfWidthAtDepth(g, depth);
      const scale = halfW * g.invJudgeHalfW;
      const isDownbeat = song.beatIsDownbeat[i] === 1;
      const t = depth < 0.45 ? depth / 0.45 : 1;
      const fade = t * t;

      ctx.beginPath();
      ctx.moveTo(g.centerX - halfW, y);
      ctx.lineTo(g.centerX + halfW, y);
      ctx.strokeStyle = isDownbeat ? whiteRgba(0.30 * fade) : whiteRgba(0.10 * fade);
      ctx.lineWidth = isDownbeat ? Math.max(1.2, 2.4 * scale) : Math.max(0.8, 1.2 * scale);
      ctx.stroke();
    }
  }

  private drawJudgmentLine(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    laneCount: number,
    pressedMask: number,
    duckVisual: number
  ): void {
    // Bone-white horizontal judgment line across all lanes
    const lineAlpha = 0.88 - duckVisual * 0.45;
    ctx.beginPath();
    ctx.moveTo(g.centerX - g.judgeHalfW, g.judgeY);
    ctx.lineTo(g.centerX + g.judgeHalfW, g.judgeY);
    ctx.strokeStyle = whiteRgba(lineAlpha);
    ctx.lineWidth = 2.5;
    ctx.stroke();

    const backY = g.receptorBackY;
    const frontY = g.receptorFrontY;
    const backHalfW = layout.receptorBackHalfW;
    const frontHalfW = layout.receptorFrontHalfW;
    const midHalf = layout.receptorMidHalf;
    const receptorStrokeBase = 0.78 * (1 - duckVisual * 0.5);

    for (let i = 0; i < laneCount; i++) {
      const backCx = layout.receptorBackCx[i];
      const frontCx = layout.receptorFrontCx[i];
      const pressed = (pressedMask & (1 << i)) !== 0;
      const glow = this.laneGlow[i];
      const pressDrop = pressed ? 2.5 : 0;

      // Outer recessed rim
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW - 2.5,
        backCx + backHalfW + 2.5,
        backY - 2 + pressDrop,
        frontCx - frontHalfW - 3,
        frontCx + frontHalfW + 3,
        frontY + 2 + pressDrop
      );
      ctx.fillStyle = '#07090C';
      ctx.fill();

      // Inner receptor housing
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW,
        backCx + backHalfW,
        backY + pressDrop,
        frontCx - frontHalfW,
        frontCx + frontHalfW,
        frontY + pressDrop
      );
      if (pressed || glow > 0.1) {
        ctx.fillStyle = laneRgba(i, pressed ? 0.90 : Math.max(0.26, glow * 0.68));
      } else {
        ctx.fillStyle = '#191E27';
      }
      ctx.fill();

      ctx.strokeStyle = pressed ? '#F4F2ED' : laneRgba(i, receptorStrokeBase);
      ctx.lineWidth = pressed ? 2.2 : 1.7;
      ctx.stroke();

      // Center strike bar
      const midY = g.receptorMidY + pressDrop;
      const midCx = (backCx + frontCx) * 0.5;
      ctx.beginPath();
      ctx.moveTo(midCx - midHalf, midY);
      ctx.lineTo(midCx + midHalf, midY);
      ctx.strokeStyle = pressed ? 'rgba(11,13,16,0.58)' : 'rgba(244,242,237,0.22)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }

  private drawNotes(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    stemIdx: StemRenderIndex,
    statusArr: Uint8Array,
    songTime: number,
    lookahead: number,
    laneCount: number,
    nativeLaneCount: LaneCount,
    duckVisual: number,
    stageAlpha: number,
    isTitle: boolean
  ): void {
    if (stemIdx.count === 0) return;

    const dimFactor = 1 - duckVisual * 0.42;
    const q = g.perspectiveRatio;
    const exitCullDepth = g.exitCullDepth;
    const halfSpanSec = (0.040 / q) * lookahead;
    const minSearchTime = songTime - lookahead * 1.15 - halfSpanSec;
    const maxSearchTime = songTime + lookahead * 1.05 + halfSpanSec;
    const laneCountTyped = laneCount as LaneCount;

    // Pass 1: Perspective Hold Ribbons — O(log H + K) via max-tail prefix binary search!
    if (stemIdx.holdCount > 0) {
      let h = lowerBound(stemIdx.holdMaxTailPrefix, songTime - 1.2, stemIdx.holdCount);
      for (; h < stemIdx.holdCount; h++) {
        if (stemIdx.holdSpotTimes[h] > maxSearchTime) break;
        const tailTime = stemIdx.holdTailTimes[h];
        if (tailTime < songTime - 1.2) continue;

        const ni = stemIdx.holdNoteIndices[h];
        const status = isTitle ? 0 : statusArr[ni];
        if (status === NOTE_HIT) continue;

        const spotTime = stemIdx.spotTimes[ni];
        const headTime = status === NOTE_HOLDING ? (songTime > spotTime ? songTime : spotTime) : spotTime;

        const headDepth = projectTimeToDepth(headTime, songTime, lookahead, q);
        const tailDepth = projectTimeToDepth(tailTime, songTime, lookahead, q);
        if (headDepth < -0.02 || tailDepth > exitCullDepth) continue;

        const clampedHead = headDepth > exitCullDepth ? exitCullDepth : headDepth;
        const clampedTail = tailDepth < 0 ? 0 : tailDepth;
        if (clampedHead <= clampedTail) continue;

        const effLane = getEffectiveLane(stemIdx.rawLanes[ni], laneCountTyped, nativeLaneCount);
        const headHalfSpanW = halfWidthAtDepth(g, clampedHead);
        const tailHalfSpanW = halfWidthAtDepth(g, clampedTail);
        const laneFrac = (effLane + 0.5) / laneCount;
        const headX = g.centerX - headHalfSpanW + laneFrac * headHalfSpanW * 2;
        const tailX = g.centerX - tailHalfSpanW + laneFrac * tailHalfSpanW * 2;
        const headY = depthToY(g, clampedHead);
        const tailY = depthToY(g, clampedTail);

        const headHalfW = ((headHalfSpanW * 2) / laneCount) * 0.15;
        const tailHalfW = ((tailHalfSpanW * 2) / laneCount) * 0.14;

        const isHolding = status === NOTE_HOLDING;
        const isMissed = status === NOTE_MISSED;
        const alpha = stageAlpha * (isHolding ? 0.94 : isMissed ? 0.45 : 0.80 * dimFactor);

        // Dark outer casing
        trapezoidQuadPath(
          ctx,
          tailX - tailHalfW - 1.5,
          tailX + tailHalfW + 1.5,
          tailY,
          headX - headHalfW - 1.5,
          headX + headHalfW + 1.5,
          headY
        );
        ctx.fillStyle = darkRgba(alpha * 0.72);
        ctx.fill();

        // Saturated perspective ribbon
        trapezoidQuadPath(
          ctx,
          tailX - tailHalfW,
          tailX + tailHalfW,
          tailY,
          headX - headHalfW,
          headX + headHalfW,
          headY
        );
        ctx.fillStyle = isMissed ? HOLD_RIBBON_MISSED : LANE_PALETTE[effLane].base;
        ctx.globalAlpha = alpha;
        ctx.fill();
        ctx.globalAlpha = 1;

        // Inner bright core ribbon
        trapezoidQuadPath(
          ctx,
          tailX - tailHalfW * 0.40,
          tailX + tailHalfW * 0.40,
          tailY,
          headX - headHalfW * 0.40,
          headX + headHalfW * 0.40,
          headY
        );
        ctx.fillStyle = isHolding
          ? whiteRgba(0.78 * stageAlpha)
          : isMissed
            ? whiteRgba(0.08 * stageAlpha)
            : whiteRgba(0.38 * dimFactor * stageAlpha);
        ctx.fill();

        // Crisp 3D tail cap
        if (tailDepth >= 0.01 && tailDepth <= exitCullDepth) {
          const tailScale = tailHalfSpanW * g.invJudgeHalfW;
          const capH = Math.max(1.5, 4.5 * tailScale);
          trapezoidQuadPath(
            ctx,
            tailX - tailHalfW * 1.15,
            tailX + tailHalfW * 1.15,
            tailY - capH,
            tailX - tailHalfW * 1.25,
            tailX + tailHalfW * 1.25,
            tailY + capH * 0.35
          );
          ctx.globalAlpha = stageAlpha;
          ctx.fillStyle = isMissed ? MISSED_PALETTE.tailCap : LANE_PALETTE[effLane].tailCap;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
      }
    }

    // Pass 2: Pre-indexed Chord Connecting Bars — O(log C + K), zero Map allocations!
    if (stemIdx.chordCount > 0) {
      ctx.lineCap = 'round';
      let c = lowerBound(stemIdx.chordSpotTimes, minSearchTime, stemIdx.chordCount);
      for (; c < stemIdx.chordCount; c++) {
        const cTime = stemIdx.chordSpotTimes[c];
        if (cTime > maxSearchTime) break;

        const offset = stemIdx.chordMemberOffsets[c];
        const mCount = stemIdx.chordMemberCounts[c];
        let anyVisible = false;
        let allMissed = true;
        let anyHolding = false;
        let minLane = 99;
        let maxLane = -1;
        let effectiveTime = cTime;

        for (let k = 0; k < mCount; k++) {
          const ni = stemIdx.chordMemberNoteIndices[offset + k];
          const status = isTitle ? 0 : statusArr[ni];
          if (status === NOTE_HIT) continue;
          anyVisible = true;
          if (status !== NOTE_MISSED) allMissed = false;
          if (status === NOTE_HOLDING) {
            anyHolding = true;
            effectiveTime = songTime;
          }
          const effLane = getEffectiveLane(stemIdx.rawLanes[ni], laneCountTyped, nativeLaneCount);
          if (effLane < minLane) minLane = effLane;
          if (effLane > maxLane) maxLane = effLane;
        }

        if (!anyVisible || minLane >= maxLane) continue;

        const depth = projectTimeToDepth(effectiveTime, songTime, lookahead, q);
        if (depth <= 0.01 || depth > exitCullDepth) continue;

        const halfW = halfWidthAtDepth(g, depth);
        const scale = halfW * g.invJudgeHalfW;
        const elev = 6.2 * scale;
        const y = depthToY(g, depth) - elev;
        const x1 = g.centerX - halfW + ((minLane + 0.5) / laneCount) * halfW * 2;
        const x2 = g.centerX - halfW + ((maxLane + 0.5) / laneCount) * halfW * 2;
        const barH = Math.max(2.2, 8.2 * scale);
        const fade = depth < 0.69 ? depth * 1.45 : 1;

        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.strokeStyle = darkRgba(0.80 * fade * stageAlpha);
        ctx.lineWidth = barH + Math.max(1.5, 3 * scale);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.strokeStyle = allMissed
          ? chordMissedRgba(0.45 * fade * stageAlpha)
          : whiteRgba((anyHolding ? 0.96 : 0.90) * fade * dimFactor * stageAlpha);
        ctx.lineWidth = barH;
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }

    // Pass 3: Solid 3D Perspective Note Pucks — O(log N + K), pooled slots, zero per-note gradient alloc!
    this.visibleCount = 0;
    let i = lowerBound(stemIdx.spotTimes, minSearchTime, stemIdx.count);
    for (; i < stemIdx.count; i++) {
      const spotTime = stemIdx.spotTimes[i];
      if (spotTime > maxSearchTime) break;

      const status = isTitle ? 0 : statusArr[i];
      if (status === NOTE_HIT) continue;

      const effectiveTime = status === NOTE_HOLDING ? songTime : spotTime;
      const centerDepth = projectTimeToDepth(effectiveTime, songTime, lookahead, q);
      if (centerDepth <= 0.005 || centerDepth > exitCullDepth) continue;

      const rawBack = projectTimeToDepth(effectiveTime + halfSpanSec, songTime, lookahead, q);
      const rawFront = projectTimeToDepth(effectiveTime - halfSpanSec, songTime, lookahead, q);
      if (rawFront <= 0.005 || rawBack > exitCullDepth) continue;

      if (this.visibleCount >= this.visiblePool.length) {
        this.visiblePool.push({
          noteIdx: 0,
          centerDepth: 0,
          frontDepth: 0,
          backDepth: 0,
          status: 0,
          effLane: 0,
        });
      }
      const slot = this.visiblePool[this.visibleCount++];
      slot.noteIdx = i;
      slot.centerDepth = centerDepth;
      slot.backDepth = rawBack < 0 ? 0 : rawBack;
      slot.frontDepth = rawFront > exitCullDepth + 0.08 ? exitCullDepth + 0.08 : rawFront;
      slot.status = status;
      slot.effLane = getEffectiveLane(stemIdx.rawLanes[i], laneCountTyped, nativeLaneCount);
    }

    // Insertion sort on the tiny visible subset (already nearly sorted back-to-front -> O(K), zero GC!)
    const pool = this.visiblePool;
    const count = this.visibleCount;
    for (let a = 1; a < count; a++) {
      const cur = pool[a];
      const curD = cur.centerDepth;
      let b = a - 1;
      while (b >= 0 && pool[b].centerDepth > curD) {
        pool[b + 1] = pool[b];
        b--;
      }
      pool[b + 1] = cur;
    }

    const dpr = g.dpr;
    for (let k = 0; k < count; k++) {
      const item = pool[k];
      const frontDepth = item.frontDepth;
      const backDepth = item.backDepth;
      if (frontDepth <= backDepth) continue;

      const centerDepth = item.centerDepth;
      const fade = centerDepth < 0.606 ? centerDepth * 1.65 : 1;
      const isMissed = item.status === NOTE_MISSED;
      const isHolding = item.status === NOTE_HOLDING;
      const effLane = item.effLane;
      const pal = isMissed ? MISSED_PALETTE : LANE_PALETTE[effLane];

      const frontHalfSpanW = halfWidthAtDepth(g, frontDepth);
      const backHalfSpanW = halfWidthAtDepth(g, backDepth);
      const frontScale = frontHalfSpanW * g.invJudgeHalfW;
      const backScale = backHalfSpanW * g.invJudgeHalfW;
      const frontLaneW = (frontHalfSpanW * 2) / laneCount;
      const backLaneW = (backHalfSpanW * 2) / laneCount;

      const laneFrac = (effLane + 0.5) / laneCount;
      const frontCx = g.centerX - frontHalfSpanW + laneFrac * frontHalfSpanW * 2;
      const backCx = g.centerX - backHalfSpanW + laneFrac * backHalfSpanW * 2;
      const frontY = depthToY(g, frontDepth);
      const backY = depthToY(g, backDepth);

      const frontHalfW = frontLaneW * 0.35;
      const backHalfW = backLaneW * 0.335;
      const frontElev = 10.5 * frontScale;
      const backElev = 9.2 * backScale;
      const outlineW = Math.max(1.0, 1.8 * frontScale);

      const noteAlpha = stageAlpha * (isMissed ? 0.44 * fade : isHolding ? 1 : fade * (0.66 + 0.34 * dimFactor));
      ctx.globalAlpha = noteAlpha;

      // 1) Deck contact shadow
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW * 1.08,
        backCx + backHalfW * 1.08,
        backY,
        frontCx - frontHalfW * 1.09,
        frontCx + frontHalfW * 1.09,
        frontY + 2.5 * frontScale
      );
      ctx.fillStyle = 'rgba(5, 6, 9, 0.72)';
      ctx.fill();

      // 2) Front vertical 3D bevel wall
      trapezoidQuadPath(
        ctx,
        frontCx - frontHalfW,
        frontCx + frontHalfW,
        frontY - frontElev,
        frontCx - frontHalfW * 0.96,
        frontCx + frontHalfW * 0.96,
        frontY
      );
      ctx.fillStyle = pal.frontWall;
      ctx.fill();
      ctx.strokeStyle = '#07090C';
      ctx.lineWidth = outlineW;
      ctx.stroke();

      // 3) Top cap face using pre-baked 0..1 vertical gradient via Y-transform (ZERO gradient allocs, 100% pixel-identical!)
      const capTopY = backY - backElev;
      const capBotY = frontY - frontElev;
      const capH = capBotY - capTopY;

      if (capH > 0.25) {
        const capGrad = isHolding
          ? this.holdingCapGradient
          : isMissed
            ? this.missedCapGradient
            : this.laneCapGradients[effLane];
        ctx.setTransform(dpr, 0, 0, dpr * capH, 0, dpr * capTopY);
        trapezoidQuadPath(
          ctx,
          backCx - backHalfW,
          backCx + backHalfW,
          0,
          frontCx - frontHalfW,
          frontCx + frontHalfW,
          1
        );
        ctx.fillStyle = capGrad ?? pal.base;
        ctx.fill();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      } else {
        trapezoidQuadPath(
          ctx,
          backCx - backHalfW,
          backCx + backHalfW,
          capTopY,
          frontCx - frontHalfW,
          frontCx + frontHalfW,
          capBotY
        );
        ctx.fillStyle = pal.base;
        ctx.fill();
      }
      ctx.strokeStyle = '#07090C';
      ctx.lineWidth = outlineW;
      ctx.stroke();

      // 4) Crisp upper specular crest inside top cap
      const midBackY = capTopY + capH * 0.16;
      const midFrontY = capTopY + capH * 0.44;
      const midBackCx = backCx + (frontCx - backCx) * 0.16;
      const midFrontCx = backCx + (frontCx - backCx) * 0.44;
      trapezoidQuadPath(
        ctx,
        midBackCx - backHalfW * 0.72,
        midBackCx + backHalfW * 0.72,
        midBackY,
        midFrontCx - frontHalfW * 0.74,
        midFrontCx + frontHalfW * 0.74,
        midFrontY
      );
      ctx.fillStyle = isHolding ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.34)';
      ctx.fill();

      // 5) Non-hue-only affordance: crisp perspective notch mark on chord members
      if (stemIdx.chordIdx[item.noteIdx] !== -1) {
        const notchY = (capTopY + capBotY) * 0.5;
        const notchCx = (backCx + frontCx) * 0.5;
        const notchHalf = (backHalfW + frontHalfW) * 0.18;
        ctx.fillStyle = 'rgba(11, 13, 16, 0.65)';
        ctx.fillRect(
          notchCx - notchHalf,
          notchY - Math.max(1, 1.3 * frontScale),
          notchHalf * 2,
          Math.max(1.5, 2.6 * frontScale)
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawEffects(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    dt: number
  ): void {
    // Hit ripples expanding outward in 3D perspective from each receptor trapezoid (zero save/restore!)
    if (this.activeRippleCount > 0) {
      const baseBackY = g.receptorBackY;
      const baseFrontY = g.receptorFrontY;
      const receptorDy = Math.max(1, baseFrontY - baseBackY);
      const backHalfW = layout.receptorBackHalfW;
      const frontHalfW = layout.receptorFrontHalfW;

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
        const backCx = layout.receptorBackCx[r.lane] ?? g.centerX;
        const frontCx = layout.receptorFrontCx[r.lane] ?? g.centerX;
        const laneSlope = (frontCx - backCx) / receptorDy;

        const backY = baseBackY - p * 5.0;
        const frontY = baseFrontY + p * 6.5;
        const rBackCx = backCx + laneSlope * (backY - baseBackY);
        const rFrontCx = frontCx + laneSlope * (frontY - baseFrontY);
        const rBackHalfW = backHalfW * (1 + p * 0.42);
        const rFrontHalfW = frontHalfW * (1 + p * 0.46);

        trapezoidQuadPath(
          ctx,
          rBackCx - rBackHalfW,
          rBackCx + rBackHalfW,
          backY,
          rFrontCx - rFrontHalfW,
          rFrontCx + rFrontHalfW,
          frontY
        );
        ctx.strokeStyle = laneRgba(r.lane, (1 - p) * 0.85);
        ctx.lineWidth = Math.max(1.2, 3.2 * (1 - p));
        ctx.stroke();
      }
    }

    // Pooled spark particles
    if (this.activeParticleCount > 0) {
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
        const alpha = 1 - p.life / p.maxLife;
        ctx.fillStyle = p.isWhite ? whiteRgba(alpha) : laneRgba(p.lane, alpha);
        const half = p.size * 0.5;
        ctx.fillRect(p.x - half, p.y - half, p.size, p.size);
      }
    }
  }

  private drawKeyLabels(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    laneCount: number,
    pressedMask: number
  ): void {
    const keys = laneCount === 4 ? LANE_KEYS_4 : LANE_KEYS_5;
    ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cy = g.judgeY + 34;

    for (let i = 0; i < laneCount; i++) {
      ctx.fillStyle = (pressedMask & (1 << i)) !== 0 ? '#F4F2ED' : 'rgba(244, 242, 237, 0.45)';
      ctx.fillText(keys[i], layout.judgeCenters[i], cy);
    }
  }

  dispose(): void {
    this.staticCanvas = null;
    this.laneGlowLayers = [];
    this.songIndex = null;
  }
}
