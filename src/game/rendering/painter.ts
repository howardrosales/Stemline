import { getEffectiveLane, getLookaheadSec, projectTimeToDepth } from '../engine';
import { judge } from '../scoring/scorer';
import { Atmosphere, STEM_THEMES, paintVenue, rgba } from './atmosphere';
import { SceneLights } from './sceneLights';
import { HoldFx } from './holdFx';
import { PALETTES, StemScene } from './sceneMood';
import { VenueTransition, VenueView } from './venueTransition';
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
import { IDLE_ROAD, RoadImpact } from './roadProgress';
import type { RoadSong } from './roadStyle';
import { Roadside } from './roadside';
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
  /** Drawn as a streak along its flight instead of a square chip. */
  streak: boolean;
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

const CUE_STYLE = {
  pocket: { label: 'POCKET', color: '#FFD86B', size: 15 },
  tight: { label: 'TIGHT', color: '#63D9C9', size: 13 },
  early: { label: 'EARLY', color: '#7BA7FF', size: 12 },
  late: { label: 'LATE', color: '#E89A6A', size: 12 },
  miss: { label: 'MISS', color: '#FF6A5C', size: 14 },
} as const;
const DECK_FADE_SEC = 0.3;

interface TimingCue {
  active: boolean;
  grade: keyof typeof CUE_STYLE;
  normOffset: number; // -1..1 clamped ratio of hit window
  life: number;
  maxLife: number;
}

const MAX_PARTICLES = 96;
const MAX_RIPPLES = 16;
const MAX_VISIBLE_NOTES = 256;
/** The deck is see-through above this share of its length and solid below it. */
const DECK_SOLID_AT = 0.22;
/** Rows of blits used to hug the road's slanted edges. */
const BLIT_BANDS = 8;
/** A paused venue only drifts, and the menu preview needs no more than 60Hz. */
const PAUSED_FRAME_SEC = 1 / 40;
const TITLE_FRAME_SEC = 1 / 75;
/** Frames slower than this while playing count against the effects budget. */
const SLOW_FRAME_SEC = 0.0215;
const SLOW_FRAMES_ALLOWED = 90;
const TIMING_WINDOW_REF_SEC = 0.101;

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

/** Half-width of the highway on a given screen row. */
function halfSpanAtY(g: HighwayGeometry, y: number): number {
  return g.topHalfW + ((y - g.topY) / g.depthSpan) * g.halfWDiff;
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

  // Cached layers, rebuilt only when what they show changes.
  private venueCanvas: AnyCanvas | null = null;
  private venueKey = '';
  private deckCanvas: AnyCanvas | null = null;
  private prevDeckCanvas: AnyCanvas | null = null;
  private deckKey = '';
  private deckFade = 0;
  /** This run's scene and lighting cues. */
  private sceneSong: RoadSong | null = null;
  private sceneLights: SceneLights;
  private transition = new VenueTransition();
  private veils = new Map<string, CanvasGradient>();
  private holdFx: HoldFx;
  private holdStart = new Float64Array(5);
  private holdEnd = new Float64Array(5);
  private holdTail = new Float32Array(5);
  private atmosphere: Atmosphere;
  private road: Roadside;
  private roadClock = 0;
  private gridStem: StemId | null = null;
  private gridColors = { faint: '', strong: '' };
  private laneGlowLayers: LaneGlowLayer[] = [];
  private glowDirty = true;

  // Cached outer rail & hold horizon-fade gradients rebuilt only on resize
  private railGradNormal: CanvasGradient | null = null;
  private railGradDucked: CanvasGradient | null = null;
  private holdDarkGrad: CanvasGradient | null = null;
  private holdCoreGrad: CanvasGradient | null = null;
  private holdMissedGrad: CanvasGradient | null = null;
  private holdLaneGrads: CanvasGradient[] = [];

  // Pre-allocated simulation & visibility pools
  private laneGlow = new Float32Array(5);
  private receptorPop = new Float32Array(5);
  private duckVisual = 0;
  private ambientOffset = 0;
  private timeSinceSnap = 0;
  private visualSongTime = 0;
  private hasVisualClock = false;
  private pipelineWarmed = false;
  private particles: Particle[] = [];
  private ripples: HitRipple[] = [];
  private particleCursor = 0;
  private rippleCursor = 0;
  private activeParticleCount = 0;
  private activeRippleCount = 0;
  private timingCue: TimingCue = {
    active: false,
    grade: 'pocket',
    normOffset: 0,
    life: 0,
    maxLife: 0.42,
  };

  /** Something visible changed since the last frame that was painted. */
  private dirty = true;
  private heldDt = 0;
  private slowFrames = 0;

  private visiblePool: VisibleNoteSlot[] = [];
  private visibleCount = 0;

  private songIndex: SongRenderIndex | null = null;
  /** Sustains let go part-way: their gem is spent and only the grey tail is left. */
  private droppedNotes: Record<StemId, Uint8Array> = {
    drums: DEFAULT_EMPTY_STATUS,
    bass: DEFAULT_EMPTY_STATUS,
    guitar: DEFAULT_EMPTY_STATUS,
    piano: DEFAULT_EMPTY_STATUS,
    other: DEFAULT_EMPTY_STATUS,
  };
  /** Bit per on-screen lane with a sustain running this frame. */
  private holdMask = 0;
  private sustainClock = 0;
  private sparkClock = 0;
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
    clockRate: 0,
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
    this.atmosphere = new Atmosphere(createSurface);
    this.road = new Roadside(createSurface);
    this.sceneLights = new SceneLights(createSurface);
    this.holdFx = new HoldFx(createSurface);
    this.geom = computeGeometry(width, height, dpr);
    this.layouts = {
      4: computeLaneLayout(this.geom, 4),
      5: computeLaneLayout(this.geom, 5),
    };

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

  private applyCanvasSize(): void {
    const g = this.geom;
    const canvas = this.ctx.canvas;
    canvas.width = Math.max(1, Math.floor(g.w * g.dpr));
    canvas.height = Math.max(1, Math.floor(g.h * g.dpr));
    this.ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

    const ctx = this.ctx;
    const fadeEndY = g.topY + g.depthSpan * 0.28;

    const holdDark = ctx.createLinearGradient(0, g.topY, 0, fadeEndY);
    holdDark.addColorStop(0, 'rgba(7, 9, 12, 0)');
    holdDark.addColorStop(1, 'rgba(7, 9, 12, 0.72)');
    this.holdDarkGrad = holdDark;

    const holdCore = ctx.createLinearGradient(0, g.topY, 0, fadeEndY);
    holdCore.addColorStop(0, 'rgba(244, 242, 237, 0)');
    holdCore.addColorStop(1, 'rgba(244, 242, 237, 1)');
    this.holdCoreGrad = holdCore;

    const holdMissed = ctx.createLinearGradient(0, g.topY, 0, fadeEndY);
    holdMissed.addColorStop(0, 'rgba(82, 88, 102, 0)');
    holdMissed.addColorStop(1, 'rgba(82, 88, 102, 1)');
    this.holdMissedGrad = holdMissed;

    this.holdLaneGrads = LANE_PALETTE.map((pal) => {
      const grad = ctx.createLinearGradient(0, g.topY, 0, fadeEndY);
      const [r, gr, b] = pal.rgb;
      grad.addColorStop(0, `rgba(${r},${gr},${b},0)`);
      grad.addColorStop(1, `rgba(${r},${gr},${b},1)`);
      return grad;
    });

    const railDucked = ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    railDucked.addColorStop(0, 'rgba(224, 90, 71, 0)');
    railDucked.addColorStop(0.22, 'rgba(224, 90, 71, 0.40)');
    railDucked.addColorStop(1, 'rgba(224, 90, 71, 0.40)');
    this.railGradDucked = railDucked;

    this.railGradNormal = null;

    this.venueKey = '';
    this.deckKey = '';
    this.veils.clear();
    this.glowDirty = true;
    this.dirty = true;
  }

  /**
   * Rebuilds everything painted ahead of time. Phones throw canvas memory away
   * in the background; without this the venue or road can come back blank.
   */
  invalidate(): void {
    this.atmosphere.invalidate();
    this.road.invalidate();
    this.sceneLights.invalidate();
    this.holdFx.invalidate();
    this.prevDeckCanvas = null;
    this.deckFade = 0;
    this.applyCanvasSize();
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
    this.hasVisualClock = false;
    this.dirty = true;
    this.stemStatuses = {
      drums: new Uint8Array(index.stems.drums.count),
      bass: new Uint8Array(index.stems.bass.count),
      guitar: new Uint8Array(index.stems.guitar.count),
      piano: new Uint8Array(index.stems.piano.count),
      other: new Uint8Array(index.stems.other.count),
    };
    this.droppedNotes = {
      drums: new Uint8Array(index.stems.drums.count),
      bass: new Uint8Array(index.stems.bass.count),
      guitar: new Uint8Array(index.stems.guitar.count),
      piano: new Uint8Array(index.stems.piano.count),
      other: new Uint8Array(index.stems.other.count),
    };
    this.warmPipeline();
  }

  /**
   * Pre-warms font shaping (EARLY/LATE timing cue + key labels) and GPU draw paths
   * before the first note arrives so the very first hit/miss never stalls mid-song.
   */
  private warmPipeline(): void {
    if (this.pipelineWarmed) return;
    this.pipelineWarmed = true;
    const ctx = this.ctx;
    const prevAlpha = ctx.globalAlpha;
    try {
      ctx.globalAlpha = 0.01;
      // Warm IBM Plex Mono font rasterization & glyph atlas in worker
      ctx.font = '600 10px "IBM Plex Mono", ui-monospace, monospace';
      ctx.fillStyle = '#E87A6A';
      ctx.fillText('LATE', -64, -64);
      ctx.fillStyle = '#7BA7FF';
      ctx.fillText('EARLY', -64, -64);
      ctx.font = '600 12px "IBM Plex Mono", ui-monospace, monospace';
      ctx.fillText('DFJKS', -64, -64);

      // Warm ducked rail gradient & stroke path
      if (this.railGradDucked) {
        ctx.beginPath();
        ctx.moveTo(-10, -10);
        ctx.lineTo(-2, -2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = this.railGradDucked;
        ctx.stroke();
      }
      // Warm stage dim fill & particle rect blend state
      ctx.fillStyle = stageDimRgba(0.05);
      ctx.fillRect(-10, -10, 2, 2);
      ctx.fillStyle = laneRgba(0, 0.5);
      ctx.fillRect(-10, -10, 2, 2);
    } finally {
      ctx.globalAlpha = prevAlpha;
    }
  }

  /** A hit flash, spark or judgement belongs to the part it was played on. */
  private clearLaneEffects(): void {
    for (const p of this.particles) p.active = false;
    for (const r of this.ripples) r.active = false;
    this.activeParticleCount = 0;
    this.activeRippleCount = 0;
    this.laneGlow.fill(0);
    this.receptorPop.fill(0);
    this.timingCue.active = false;
  }

  applySnapshot(snapshot: RenderFrameSnapshot): void {
    if (snapshot.activeStem !== this.lastSnapshot.activeStem) this.clearLaneEffects();
    const prevPhase = this.lastSnapshot.phase;
    const prevRate = this.lastSnapshot.clockRate ?? 0;
    const jumped = Math.abs(snapshot.songTime - this.lastSnapshot.songTime) > 0.12;
    const last = this.lastSnapshot;
    // The road is only sent when it changes; keep the one already in hand.
    if (snapshot.road === undefined) snapshot.road = last.road;
    if (
      snapshot.phase !== last.phase ||
      snapshot.activeStem !== last.activeStem ||
      snapshot.laneCount !== last.laneCount ||
      snapshot.scrollSpeed !== last.scrollSpeed ||
      snapshot.songTime !== last.songTime ||
      snapshot.pressedMask !== last.pressedMask ||
      snapshot.ducked !== last.ducked ||
      snapshot.motion !== last.motion ||
      snapshot.road !== last.road ||
      snapshot.fullStatus ||
      snapshot.statusDeltas
    ) {
      this.dirty = true;
    }
    this.lastSnapshot = snapshot;
    this.timeSinceSnap = 0;

    if (
      !this.hasVisualClock ||
      snapshot.phase !== prevPhase ||
      (snapshot.clockRate ?? 0) !== prevRate ||
      jumped
    ) {
      this.visualSongTime = snapshot.songTime;
      this.hasVisualClock = true;
    }

    const statusArr = this.stemStatuses[snapshot.activeStem];
    if (snapshot.fullStatus && statusArr.length === snapshot.fullStatus.length) {
      statusArr.set(snapshot.fullStatus);
      this.droppedNotes[snapshot.activeStem].fill(0);
    } else if (snapshot.statusDeltas && snapshot.statusDeltas.length > 0) {
      const d = snapshot.statusDeltas;
      for (let i = 0; i < d.length; i += 2) {
        const idx = d[i];
        if (idx >= 0 && idx < statusArr.length) {
          const dropped = this.droppedNotes[snapshot.activeStem];
          if (d[i + 1] !== NOTE_MISSED) dropped[idx] = 0;
          else if (statusArr[idx] === NOTE_HOLDING) dropped[idx] = 1;
          statusArr[idx] = d[i + 1];
        }
      }
    }
  }

  setRoadSong(song: RoadSong | null): void {
    this.dirty = true;
    this.road.setSong(song);
    this.sceneSong = song;
  }

  roadImpact(impact: RoadImpact): void {
    this.dirty = true;
    if (this.lastSnapshot.motion !== false) this.road.impact(impact);
  }

  spawnHitBurst(lane: number, laneCount: number, isChord: boolean): void {
    this.dirty = true;
    if (this.lastSnapshot.motion !== false) this.road.hit(lane, laneCount, isChord);
    const g = this.geom;
    const layout = this.layouts[laneCount as LaneCount] ?? this.layouts[4];
    const cx = layout.judgeCenters[lane] ?? g.centerX;
    const cy = g.judgeY;

    this.laneGlow[lane] = 1.0;
    this.receptorPop[lane] = isChord ? 1.0 : 0.82;

    const ripple = this.ripples[this.rippleCursor];
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
    if (!ripple.active) this.activeRippleCount++;
    ripple.active = true;
    ripple.lane = lane;
    ripple.life = 0;
    ripple.maxLife = isChord ? 0.34 : 0.26;

    const count = isChord ? 10 : 6;
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
      if (!p.active) this.activeParticleCount++;
      const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.5;
      const speed = 80 + Math.random() * (isChord ? 185 : 130);
      p.active = true;
      p.x = cx + (Math.random() - 0.5) * 26;
      p.y = cy;
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed - 30;
      p.life = 0;
      p.maxLife = 0.24 + Math.random() * 0.20;
      p.size = 2.4 + Math.random() * (isChord ? 3.2 : 2.2);
      p.lane = lane;
      p.isWhite = i % 3 === 0;
      p.streak = false;
    }
  }

  /**
   * Shows the judgement (Pocket / Tight / Early / Late / Miss) just above the
   * judgment line, with a notch marking where inside the window the tap landed.
   */
  showTimingFeedback(deltaSec: number, isMiss: boolean): void {
    const absDelta = Math.abs(deltaSec);
    if (!isMiss && absDelta > TIMING_WINDOW_REF_SEC + 0.001) return;
    const cue = this.timingCue;
    this.dirty = true;
    cue.active = true;
    cue.grade = isMiss ? 'miss' : judge(deltaSec);
    const rawNorm = isMiss ? 0 : deltaSec / TIMING_WINDOW_REF_SEC;
    cue.normOffset = Math.max(-1, Math.min(1, rawNorm));
    cue.life = 0;
    cue.maxLife = 0.40;
  }

  flare(): void {
    this.dirty = true;
    this.atmosphere.flare();
  }

  isIdle(phase: GamePhase = this.lastSnapshot.phase): boolean {
    if (phase === 'paused' && this.lastSnapshot.motion !== false) return false;
    if (phase !== 'paused' && phase !== 'ended') return false;
    if (this.activeParticleCount > 0 || this.activeRippleCount > 0 || this.timingCue.active) {
      return false;
    }
    if (this.transition.busy || this.deckFade > 0 || this.atmosphere.busy || this.road.busy) return false;
    const targetDuck = 0;
    if (Math.abs(this.duckVisual - targetDuck) > 0.005) return false;
    for (let i = 0; i < 5; i++) {
      if (this.laneGlow[i] > 0.005 || this.receptorPop[i] > 0.005) return false;
    }
    return true;
  }

  private layerSurface(current: AnyCanvas | null, pw: number, ph: number): AnyCanvas {
    if (!current) return this.createSurface(pw, ph);
    if (current.width !== pw || current.height !== ph) {
      current.width = pw;
      current.height = ph;
    }
    return current;
  }

  /** The venue's sky and scenery. Never includes the road. */
  private ensureVenueLayer(view: VenueView): void {
    const key = `${view.stem}|${view.scene?.key ?? ''}`;
    if (this.venueKey === key && this.venueCanvas) return;
    const g = this.geom;
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    this.venueCanvas = this.layerSurface(this.venueCanvas, pw, ph);
    const ctx = get2dCtx(this.venueCanvas, false);
    if (!ctx) return;
    this.venueKey = key;
    ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);
    paintVenue(ctx, g, view.stem, this.createSurface, view.scene);
  }

  /**
   * The road surface, on its own layer above everything the venue does, so no
   * effect tints it and no rumble can show a second, shifted copy of it.
   */
  private ensureDeckLayer(laneCount: LaneCount, stem: StemId): void {
    const key = `${stem}|${laneCount}`;
    if (this.deckKey === key && this.deckCanvas) return;
    const g = this.geom;
    const pw = Math.max(1, Math.floor(g.w * g.dpr));
    const ph = Math.max(1, Math.floor(g.h * g.dpr));
    // Same shape, new colours: blend over from the old surface.
    const recolour =
      this.deckCanvas !== null &&
      this.deckKey.endsWith(`|${laneCount}`) &&
      this.lastSnapshot.motion !== false;
    if (recolour) {
      const spare = this.prevDeckCanvas;
      this.prevDeckCanvas = this.deckCanvas;
      this.deckCanvas = spare;
      this.deckFade = DECK_FADE_SEC;
    } else {
      this.deckFade = 0;
    }
    this.deckCanvas = this.layerSurface(this.deckCanvas, pw, ph);
    const ctx = get2dCtx(this.deckCanvas, true);
    if (!ctx) return;
    this.deckKey = key;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect?.(0, 0, pw, ph);
    this.paintDeck(ctx, laneCount, this.layouts[laneCount], STEM_THEMES[stem]);
  }

  /**
   * Blits only the pixels the road occupies, cut on whole device pixels so the
   * cached layer lands one to one (no resampling, no seams between rows).
   */
  private drawDeck(ctx: AnyCanvasCtx, dt: number): void {
    const g = this.geom;
    const blit = (layer: AnyCanvas) => {
      const top = Math.max(0, Math.floor(g.topY * g.dpr));
      const rows = layer.height - top;
      for (let i = 0; i < BLIT_BANDS; i++) {
        const y0 = top + Math.floor((rows * i) / BLIT_BANDS);
        const y1 = top + Math.floor((rows * (i + 1)) / BLIT_BANDS);
        if (y1 <= y0) continue;
        // The road is widest at the bottom of each band.
        const half = halfSpanAtY(g, y1 / g.dpr) + 3;
        const x0 = Math.max(0, Math.floor((g.centerX - half) * g.dpr));
        const x1 = Math.min(layer.width, Math.ceil((g.centerX + half) * g.dpr));
        this.copy(ctx, layer, x0, y0, x1 - x0, y1 - y0);
      }
    };
    if (this.deckFade > 0 && this.prevDeckCanvas && this.deckCanvas) {
      this.deckFade = Math.max(0, this.deckFade - dt);
      blit(this.prevDeckCanvas);
      ctx.globalAlpha = 1 - this.deckFade / DECK_FADE_SEC;
      blit(this.deckCanvas);
      ctx.globalAlpha = 1;
    } else if (this.deckCanvas) {
      blit(this.deckCanvas);
    }
  }

  /** Copies a device-pixel rectangle of a cached layer to the same place. */
  private copy(ctx: AnyCanvasCtx, layer: AnyCanvas, x: number, y: number, w: number, h: number): void {
    if (w <= 0 || h <= 0) return;
    const r = this.geom.dpr;
    ctx.drawImage(layer, x, y, w, h, x / r, y / r, w / r, h / r);
  }

  /**
   * The cached venue, minus what the solid part of the road is about to cover:
   * on a phone that is close to half the screen not painted twice.
   */
  private drawVenue(ctx: AnyCanvasCtx, layer: AnyCanvas): void {
    const g = this.geom;
    const pw = layer.width;
    const ph = layer.height;
    const solidY = g.topY + (g.bottomY - g.topY) * DECK_SOLID_AT + 1;
    const split = Math.max(0, Math.min(ph, Math.ceil(solidY * g.dpr)));
    this.copy(ctx, layer, 0, 0, pw, split);
    for (let i = 0; i < BLIT_BANDS; i++) {
      const y0 = split + Math.floor(((ph - split) * i) / BLIT_BANDS);
      const y1 = split + Math.floor(((ph - split) * (i + 1)) / BLIT_BANDS);
      if (y1 <= y0) continue;
      // Narrowest at the top of the band; stay a little inside the road's edge.
      const half = halfSpanAtY(g, y0 / g.dpr) - 2;
      const left = Math.min(pw, Math.ceil((g.centerX - half) * g.dpr));
      const right = Math.max(left, Math.floor((g.centerX + half) * g.dpr));
      this.copy(ctx, layer, 0, y0, left, y1 - y0);
      this.copy(ctx, layer, right, y0, pw - right, y1 - y0);
    }
  }

  /** The haze a new venue arrives through, in the colours of the one coming. */
  private drawVeil(ctx: AnyCanvasCtx, stem: StemId, scene: StemScene | undefined, alpha: number): void {
    const g = this.geom;
    const key = `${stem}|${scene?.palette ?? -1}`;
    let grad = this.veils.get(key);
    if (!grad) {
      const theme = STEM_THEMES[stem];
      const palette = scene ? PALETTES[stem][scene.palette] : undefined;
      const sky = palette?.sky ?? theme.sky;
      const horizon = Math.min(0.85, Math.max(0.1, (g.topY + g.depthSpan * 0.06) / g.h));
      grad = ctx.createLinearGradient(0, 0, 0, g.h);
      grad.addColorStop(0, sky[0]);
      grad.addColorStop(horizon, sky[1]);
      grad.addColorStop(Math.min(1, horizon + 0.35), sky[2]);
      grad.addColorStop(1, sky[2]);
      this.veils.set(key, grad);
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, g.w, g.h);
    ctx.globalAlpha = 1;
  }

  private paintDeck(
    bctx: AnyCanvasCtx,
    laneCount: LaneCount,
    layout: LaneLayoutCache,
    theme: (typeof STEM_THEMES)[StemId]
  ): void {
    const g = this.geom;
    bctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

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
    deckGrad.addColorStop(0.22, theme.deck[0]);
    deckGrad.addColorStop(0.55, theme.deck[1]);
    deckGrad.addColorStop(1, theme.deck[2]);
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

      // Smooth vertical gradients look identical at 1x logical pixels and cut mobile GPU fill 4x on DPR>=2.
      const surf = this.createSurface(boxW, boxH);
      const lctx = get2dCtx(surf, true);
      if (lctx) {
        lctx.setTransform(1, 0, 0, 1, -minX, -glowTopY);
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

  /** Thins ambient effects for good if the device keeps missing frames. */
  private watchFrameRate(dt: number): void {
    if (this.atmosphere.lowDetail || dt > 0.1) return;
    this.slowFrames = Math.max(0, this.slowFrames + (dt > SLOW_FRAME_SEC ? 1 : -0.5));
    if (this.slowFrames > SLOW_FRAMES_ALLOWED) {
      this.atmosphere.lowDetail = true;
      this.sceneLights.lowDetail = true;
    }
  }

  /** How long a frame may be put off when nothing has changed on the chart. */
  private frameInterval(): number {
    const phase = this.lastSnapshot.phase;
    if (phase === 'title') return TITLE_FRAME_SEC;
    if (phase !== 'paused') return 0;
    const lively =
      this.activeParticleCount > 0 ||
      this.activeRippleCount > 0 ||
      this.timingCue.active ||
      this.transition.busy ||
      this.deckFade > 0 ||
      this.atmosphere.busy ||
      this.road.busy;
    return lively ? 0 : PAUSED_FRAME_SEC;
  }

  render(frameDt: number, snapshotOverride?: RenderFrameSnapshot): void {
    this.heldDt += frameDt;
    if (!this.dirty && !snapshotOverride && this.heldDt < this.frameInterval()) return;
    // Time held back by a skipped frame is paid out here, so nothing slows down.
    const dt = this.heldDt;
    this.heldDt = 0;
    this.dirty = false;
    if (this.lastSnapshot.phase === 'playing' && (this.lastSnapshot.clockRate ?? 0) > 0) {
      this.watchFrameRate(frameDt);
    }

    const snap = snapshotOverride ?? this.lastSnapshot;
    if (snapshotOverride) {
      this.lastSnapshot = snapshotOverride;
      this.timeSinceSnap = 0;
    }

    const song = this.songIndex;
    const ctx = this.ctx;
    const g = this.geom;
    const laneCount = snap.laneCount;
    const layout = this.layouts[laneCount];
    const isTitle = snap.phase === 'title';
    const isDucked = snap.phase === 'playing' && snap.ducked;

    // Framerate-independent exponential decay for silky 60/90/120Hz motion
    const targetDuck = isDucked ? 1 : 0;
    const duckFactor = 1 - Math.exp(-dt * 11);
    this.duckVisual += (targetDuck - this.duckVisual) * duckFactor;
    if (Math.abs(targetDuck - this.duckVisual) < 0.002) {
      this.duckVisual = targetDuck;
    }

    if (isTitle) {
      this.ambientOffset += dt * 0.65;
    } else if (snap.phase === 'playing' && (snap.clockRate ?? 0) > 0) {
      this.timeSinceSnap += dt;
    }

    const glowDecay = Math.exp(-dt * 9.5);
    const popDecay = Math.exp(-dt * 15);
    for (let i = 0; i < 5; i++) {
      const gv = this.laneGlow[i] * glowDecay;
      this.laneGlow[i] = gv > 0.008 ? gv : 0;
      const pv = this.receptorPop[i] * popDecay;
      this.receptorPop[i] = pv > 0.008 ? pv : 0;
    }

    const lookahead = getLookaheadSec(snap.scrollSpeed) * g.lookaheadScale;
    const clockRate = snap.phase === 'playing' ? (snap.clockRate ?? 0) : 0;

    let displaySongTime = 0;
    if (!song) {
      this.hasVisualClock = false;
    } else if (isTitle) {
      displaySongTime = this.ambientOffset % Math.max(0.5, song.duration);
    } else if (clockRate > 0) {
      // Phase-locked monotonic visual clock: advances cleanly by display VSync dt
      // and gently pulls toward authoritative audio time to remove AudioContext
      // quantum staircase jitter and backward worker-phase snaps.
      if (!this.hasVisualClock) {
        this.visualSongTime = snap.songTime;
        this.hasVisualClock = true;
      } else {
        const target = snap.songTime + Math.min(0.032, this.timeSinceSnap * clockRate);
        const step = dt * clockRate;
        const predicted = this.visualSongTime + step;
        const err = target - predicted;
        if (Math.abs(err) > 0.065) {
          this.visualSongTime = snap.songTime;
        } else {
          const corrected = predicted + err * Math.min(1, dt * 10);
          // Clamp out tiny backward steps caused by asynchronous message arrival jitter
          this.visualSongTime =
            corrected < this.visualSongTime && err > -0.015 ? this.visualSongTime : corrected;
        }
      }
      displaySongTime = this.visualSongTime;
    } else {
      this.visualSongTime = snap.songTime;
      this.hasVisualClock = true;
      displaySongTime = snap.songTime;
    }

    const motion = snap.motion !== false;
    const sceneNow = this.sceneSong?.scene?.[snap.activeStem];
    // One venue at a time: while the haze rises this is still the previous one.
    const venue = this.transition.update(
      { stem: snap.activeStem, scene: sceneNow, chapters: this.sceneSong?.chapters ?? [] },
      dt,
      motion
    );
    const veil = this.transition.veil;
    const venueStem = venue.stem;
    this.ensureVenueLayer(venue);
    this.ensureDeckLayer(laneCount, venueStem);
    this.ensureGlowLayers(laneCount);
    this.ensureVenuePaint(venueStem);

    // Construction, set pieces and the rumble are settled before anything is drawn.
    // The menu preview always shows the open road, not the last run's.
    this.road.setSignals(isTitle ? IDLE_ROAD : (snap.road ?? IDLE_ROAD));
    this.road.update(dt, venueStem, motion);
    const { shakeX, shakeY } = this.road;
    const shaking = shakeX !== 0 || shakeY !== 0;

    // Living venue, painted under everything the player has to read.
    // The venue keeps drifting while paused and through countdowns, when the chart is
    // held still (clockRate 0). The beat pulse stays quiet until playback resumes.
    const ambientMoving = motion && snap.phase !== 'ended';
    const beatMoving = motion && (isTitle || (snap.phase === 'playing' && (snap.clockRate ?? 0) > 0));
    const pulse = beatMoving && song ? this.beatPulse(song, snap, isTitle) : 0;
    this.atmosphere.update(dt, ambientMoving);
    if (ambientMoving) this.roadClock += dt;

    const roadFrame = {
      songTime: displaySongTime,
      lookahead,
      clock: this.roadClock,
      pulse,
      presence: (1 - 0.7 * this.duckVisual) * (isTitle ? 0.7 : 1),
      motion,
    };

    // 1. BACKDROP: everything behind the road. Only this jolts in a rumble,
    // slightly over-sized so no screen edge shows.
    if (shaking) {
      ctx.save();
      ctx.translate(shakeX, shakeY);
    }
    if (this.venueCanvas) {
      // A rumble over-sizes it; otherwise it is copied pixel for pixel.
      if (shaking) ctx.drawImage(this.venueCanvas, -14, -14, g.w + 28, g.h + 28);
      else this.drawVenue(ctx, this.venueCanvas);
    }
    this.atmosphere.draw(ctx, g, venueStem, {
      energy: Math.min(1, this.road.energy),
      pulse,
    });
    if (venue.scene) {
      this.sceneLights.draw(ctx, g, venueStem, venue.scene, venue.chapters, {
        // The menu shows the lighting the song opens with: what Play will look like.
        songTime: isTitle ? 0 : Math.max(0, displaySongTime),
        clock: this.roadClock,
        pulse,
        motion,
        presence: 1 - 0.6 * this.duckVisual,
      });
    }
    this.road.drawBackdrop(ctx, g, venueStem, roadFrame);
    if (shaking) ctx.restore();
    if (veil > 0.004) this.drawVeil(ctx, snap.activeStem, sceneNow, veil);

    // 2. GROUND: the deck, then the kerbs and roadside attached to its edges.
    this.drawDeck(ctx, dt);
    roadFrame.presence *= 1 - veil;
    this.road.draw(ctx, g, venueStem, roadFrame);

    // 2. Pre-baked lane press / hit glow overlays (0 gradients, 1x soft texture!)
    for (let i = 0; i < laneCount; i++) {
      const pressed = (snap.pressedMask & (1 << i)) !== 0;
      const glow = this.laneGlow[i];
      if (pressed || glow > 0.015) {
        const layer = this.laneGlowLayers[i];
        if (layer) {
          ctx.globalAlpha = pressed ? Math.max(0.19, glow * 0.27) : glow * 0.24;
          ctx.drawImage(layer.canvas, layer.x, layer.y, layer.w, layer.h);
        }
      }
    }
    ctx.globalAlpha = 1;

    // Outer edge rails — fade from 0 at horizon and shift warmer/dimmer when ducked
    ctx.beginPath();
    for (const side of [-1, 1]) {
      ctx.moveTo(g.centerX + side * g.topHalfW, g.topY);
      ctx.lineTo(g.centerX + side * g.bottomHalfW, g.bottomY);
    }
    // The rails thicken as the road is built.
    ctx.lineWidth = Math.max(1.2, 2 * g.unitScale) * (1 + 0.9 * this.road.energy);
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

    // 3. Beat / downbeat grid lines (binary search + batched full-opacity paths!)
    this.drawGridLines(ctx, g, song, displaySongTime, lookahead);

    // 4. Judgment line + perspective receptors
    this.drawJudgmentLine(ctx, g, layout, laneCount, snap.pressedMask, this.duckVisual);

    // 5. Notes (O(log N + K) binary-search sliced holds -> chord bars -> 3D beveled pucks)
    const stemIdx = song.stems[snap.activeStem];
    const statusArr = isTitle ? DEFAULT_EMPTY_STATUS : this.stemStatuses[snap.activeStem];
    const stageAlpha = isTitle ? 0.42 : 1.0;
    const duckForNotes = isTitle ? 0.25 : this.duckVisual;
    this.holdMask = 0;
    this.drawNotes(
      ctx,
      g,
      stemIdx,
      statusArr,
      isTitle ? DEFAULT_EMPTY_STATUS : this.droppedNotes[snap.activeStem],
      displaySongTime,
      lookahead,
      laneCount,
      song.nativeLaneCount,
      duckForNotes,
      stageAlpha,
      isTitle
    );

    // 6. Pooled hit ripples & spark particles
    if (!isTitle) this.drawSustains(ctx, g, layout, laneCount, snap, displaySongTime, dt);
    this.drawEffects(ctx, g, layout, dt);

    // 7. Key labels beneath receptors on desktop
    if (!g.isCompact) {
      this.drawKeyLabels(ctx, g, layout, laneCount, snap.pressedMask);
    }
  }

  /** Rail gradient and beat-line tint follow the venue. */
  private ensureVenuePaint(stem: StemId): void {
    if (this.gridStem === stem && this.railGradNormal) return;
    this.gridStem = stem;
    const g = this.geom;
    const theme = STEM_THEMES[stem];
    const rail = this.ctx.createLinearGradient(0, g.topY, 0, g.bottomY);
    rail.addColorStop(0, rgba(theme.rail, 0));
    rail.addColorStop(0.22, rgba(theme.rail, 0.62));
    rail.addColorStop(1, rgba(theme.rail, 0.62));
    this.railGradNormal = rail;
    this.gridColors = { faint: rgba(theme.line, 0.13), strong: rgba(theme.line, 0.36) };
  }

  private beatPulse(song: SongRenderIndex, snap: RenderFrameSnapshot, isTitle: boolean): number {
    const time = isTitle
      ? this.ambientOffset % Math.max(0.5, song.duration)
      : snap.songTime + this.timeSinceSnap;
    const i = lowerBound(song.beats, time, song.beatCount) - 1;
    if (i < 0) return 0;
    const strength = song.beatIsDownbeat[i] === 1 ? 1 : 0.62;
    return strength * Math.exp(-(time - song.beats[i]) * 6.5);
  }

  private drawGridLines(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    song: SongRenderIndex,
    songTime: number,
    lookahead: number
  ): void {
    if (song.beatCount === 0) return;
    const u = g.unitScale;
    const q = g.perspectiveRatio;
    const minSearchTime = songTime - lookahead * 1.1;
    const maxSearchTime = songTime + lookahead * 1.05;
    const startIdx = lowerBound(song.beats, minSearchTime, song.beatCount);

    // First draw fading far-horizon lines individually, batching all full-opacity lines into 2 strokes.
    let hasFullBeats = false;
    let hasFullDownbeats = false;

    for (let i = startIdx; i < song.beatCount; i++) {
      const beatTime = song.beats[i];
      if (beatTime > maxSearchTime) break;

      const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
      if (depth <= 0.01 || depth > g.bottomDepth) continue;

      const isDownbeat = song.beatIsDownbeat[i] === 1;
      if (depth >= 0.45) {
        if (isDownbeat) hasFullDownbeats = true;
        else hasFullBeats = true;
        continue;
      }

      const y = depthToY(g, depth);
      const halfW = halfWidthAtDepth(g, depth);
      const scale = halfW * g.invJudgeHalfW;
      const t = depth / 0.45;
      const fade = t * t;

      ctx.beginPath();
      ctx.moveTo(g.centerX - halfW, y);
      ctx.lineTo(g.centerX + halfW, y);
      ctx.strokeStyle = isDownbeat ? whiteRgba(0.30 * fade) : whiteRgba(0.10 * fade);
      ctx.lineWidth = isDownbeat ? Math.max(0.9, 2.4 * scale * u) : Math.max(0.65, 1.2 * scale * u);
      ctx.stroke();
    }

    if (hasFullBeats) {
      ctx.beginPath();
      for (let i = startIdx; i < song.beatCount; i++) {
        const beatTime = song.beats[i];
        if (beatTime > maxSearchTime) break;
        if (song.beatIsDownbeat[i] === 1) continue;
        const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
        if (depth < 0.45 || depth > g.bottomDepth) continue;
        const y = depthToY(g, depth);
        const halfW = halfWidthAtDepth(g, depth);
        ctx.moveTo(g.centerX - halfW, y);
        ctx.lineTo(g.centerX + halfW, y);
      }
      ctx.strokeStyle = this.gridColors.faint;
      ctx.lineWidth = Math.max(0.75, 1.2 * u);
      ctx.stroke();
    }

    if (hasFullDownbeats) {
      ctx.beginPath();
      for (let i = startIdx; i < song.beatCount; i++) {
        const beatTime = song.beats[i];
        if (beatTime > maxSearchTime) break;
        if (song.beatIsDownbeat[i] !== 1) continue;
        const depth = projectTimeToDepth(beatTime, songTime, lookahead, q);
        if (depth < 0.45 || depth > g.bottomDepth) continue;
        const y = depthToY(g, depth);
        const halfW = halfWidthAtDepth(g, depth);
        ctx.moveTo(g.centerX - halfW, y);
        ctx.lineTo(g.centerX + halfW, y);
      }
      ctx.strokeStyle = this.gridColors.strong;
      ctx.lineWidth = Math.max(1.0, 2.2 * u);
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
    const u = g.unitScale;
    // Bone-white horizontal judgment line across all lanes
    const lineAlpha = 0.88 - duckVisual * 0.45;
    ctx.beginPath();
    ctx.moveTo(g.centerX - g.judgeHalfW, g.judgeY);
    ctx.lineTo(g.centerX + g.judgeHalfW, g.judgeY);
    ctx.strokeStyle = whiteRgba(lineAlpha);
    ctx.lineWidth = Math.max(1.5, 2.5 * u);
    ctx.stroke();

    const backY = g.receptorBackY;
    const frontY = g.receptorFrontY;
    const backHalfW = layout.receptorBackHalfW;
    const frontHalfW = layout.receptorFrontHalfW;
    const midHalf = layout.receptorMidHalf;
    const receptorStrokeBase = 0.78 * (1 - duckVisual * 0.5);
    const rimBackPad = 2.5 * u;
    const rimFrontPad = 3 * u;
    const rimYPad = 2 * u;

    for (let i = 0; i < laneCount; i++) {
      const backCx = layout.receptorBackCx[i];
      const frontCx = layout.receptorFrontCx[i];
      const pressed = (pressedMask & (1 << i)) !== 0;
      const glow = this.laneGlow[i];
      const pop = this.receptorPop[i];
      const popExpand = pop * 2.8 * u;
      const pressDrop = (pressed ? 2.2 : -pop * 1.6) * u;

      // Outer recessed rim
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW - rimBackPad - popExpand,
        backCx + backHalfW + rimBackPad + popExpand,
        backY - rimYPad + pressDrop,
        frontCx - frontHalfW - rimFrontPad - popExpand,
        frontCx + frontHalfW + rimFrontPad + popExpand,
        frontY + rimYPad + pressDrop
      );
      ctx.fillStyle = '#07090C';
      ctx.fill();

      // Inner receptor housing
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW - popExpand * 0.7,
        backCx + backHalfW + popExpand * 0.7,
        backY + pressDrop,
        frontCx - frontHalfW - popExpand * 0.7,
        frontCx + frontHalfW + popExpand * 0.7,
        frontY + pressDrop
      );
      if (pressed || glow > 0.08) {
        ctx.fillStyle = laneRgba(i, pressed ? 0.90 : Math.max(0.20, glow * 0.72));
      } else {
        ctx.fillStyle = '#191E27';
      }
      ctx.fill();

      ctx.strokeStyle = pressed ? '#F4F2ED' : laneRgba(i, receptorStrokeBase);
      ctx.lineWidth = Math.max(1.1, (pressed ? 2.2 : 1.7) * u);
      ctx.stroke();

      // Center strike bar
      const midY = g.receptorMidY + pressDrop;
      const midCx = (backCx + frontCx) * 0.5;
      ctx.beginPath();
      ctx.moveTo(midCx - midHalf, midY);
      ctx.lineTo(midCx + midHalf, midY);
      ctx.strokeStyle = pressed ? 'rgba(11,13,16,0.58)' : 'rgba(244,242,237,0.22)';
      ctx.lineWidth = Math.max(1.0, 1.6 * u);
      ctx.stroke();
    }
  }

  private drawNotes(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    stemIdx: StemRenderIndex,
    statusArr: Uint8Array,
    spent: Uint8Array,
    songTime: number,
    lookahead: number,
    laneCount: number,
    nativeLaneCount: LaneCount,
    duckVisual: number,
    stageAlpha: number,
    isTitle: boolean
  ): void {
    if (stemIdx.count === 0) return;

    const u = g.unitScale;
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
        const effLane = getEffectiveLane(stemIdx.rawLanes[ni], laneCountTyped, nativeLaneCount);
        const dropped = spent[ni] === 1;
        // A held tail drains into the receptor, however early it was struck.
        const headTime = status === NOTE_HOLDING ? songTime : spotTime;
        if (status === NOTE_HOLDING) {
          this.holdMask |= 1 << effLane;
          this.holdStart[effLane] = spotTime;
          this.holdEnd[effLane] = tailTime;
          this.holdTail[effLane] = projectTimeToDepth(tailTime, songTime, lookahead, q);
        }

        const headDepth = projectTimeToDepth(headTime, songTime, lookahead, q);
        const tailDepth = projectTimeToDepth(tailTime, songTime, lookahead, q);
        if (headDepth < -0.02 || tailDepth > exitCullDepth) continue;

        // What was already played is gone: it never reappears below the line.
        const headLimit = dropped ? 1 : exitCullDepth;
        const clampedHead = headDepth > headLimit ? headLimit : headDepth;
        const clampedTail = tailDepth < 0 ? 0 : tailDepth;
        if (clampedHead <= clampedTail) continue;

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
        const crossesHorizon = clampedTail < 0.28;

        // Dark outer casing
        const holdPad = 1.5 * u;
        trapezoidQuadPath(
          ctx,
          tailX - tailHalfW - holdPad,
          tailX + tailHalfW + holdPad,
          tailY,
          headX - headHalfW - holdPad,
          headX + headHalfW + holdPad,
          headY
        );
        if (crossesHorizon && this.holdDarkGrad) {
          ctx.fillStyle = this.holdDarkGrad;
          ctx.globalAlpha = alpha;
          ctx.fill();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillStyle = darkRgba(alpha * 0.72);
          ctx.fill();
        }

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
        const laneGrad = crossesHorizon ? (isMissed ? this.holdMissedGrad : this.holdLaneGrads[effLane]) : null;
        ctx.fillStyle = laneGrad ?? (isMissed ? HOLD_RIBBON_MISSED : LANE_PALETTE[effLane].base);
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
        const coreAlpha = isHolding
          ? 0.78 * stageAlpha
          : isMissed
            ? 0.08 * stageAlpha
            : 0.38 * dimFactor * stageAlpha;
        if (crossesHorizon && this.holdCoreGrad) {
          ctx.fillStyle = this.holdCoreGrad;
          ctx.globalAlpha = coreAlpha;
          ctx.fill();
          ctx.globalAlpha = 1;
        } else {
          ctx.fillStyle = whiteRgba(coreAlpha);
          ctx.fill();
        }

        // Crisp 3D tail cap
        if (tailDepth >= 0.01 && tailDepth <= exitCullDepth) {
          const tailScale = tailHalfSpanW * g.invJudgeHalfW;
          const capFade = tailDepth < 0.28 ? tailDepth / 0.28 : 1;
          const capH = Math.max(1.2, 4.5 * tailScale * u);
          trapezoidQuadPath(
            ctx,
            tailX - tailHalfW * 1.15,
            tailX + tailHalfW * 1.15,
            tailY - capH,
            tailX - tailHalfW * 1.25,
            tailX + tailHalfW * 1.25,
            tailY + capH * 0.35
          );
          ctx.globalAlpha = stageAlpha * capFade;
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
        let minLane = 99;
        let maxLane = -1;

        for (let k = 0; k < mCount; k++) {
          const ni = stemIdx.chordMemberNoteIndices[offset + k];
          const status = isTitle ? 0 : statusArr[ni];
          if (status === NOTE_HIT || status === NOTE_HOLDING) continue;
          if (spent[ni] === 1) continue;
          anyVisible = true;
          if (status !== NOTE_MISSED) allMissed = false;
          const effLane = getEffectiveLane(stemIdx.rawLanes[ni], laneCountTyped, nativeLaneCount);
          if (effLane < minLane) minLane = effLane;
          if (effLane > maxLane) maxLane = effLane;
        }

        if (!anyVisible || minLane >= maxLane) continue;

        const depth = projectTimeToDepth(cTime, songTime, lookahead, q);
        if (depth <= 0.01 || depth > exitCullDepth) continue;

        const halfW = halfWidthAtDepth(g, depth);
        const scale = halfW * g.invJudgeHalfW;
        const y = depthToY(g, depth) - 4.8 * scale * u;
        const span = halfSpanAtY(g, y);
        const x1 = g.centerX - span + ((minLane + 0.5) / laneCount) * span * 2;
        const x2 = g.centerX - span + ((maxLane + 0.5) / laneCount) * span * 2;
        const barH = Math.max(1.8, 8.2 * scale * u);
        const fade = depth < 0.69 ? depth * 1.45 : 1;

        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.strokeStyle = darkRgba(0.80 * fade * stageAlpha);
        ctx.lineWidth = barH + Math.max(1.0, 3 * scale * u);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.strokeStyle = allMissed
          ? chordMissedRgba(0.45 * fade * stageAlpha)
          : whiteRgba(0.90 * fade * dimFactor * stageAlpha);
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
      // A held gem has been struck: the receptor shows the sustain instead.
      if (status === NOTE_HIT || status === NOTE_HOLDING) continue;
      if (spent[i] === 1) continue;

      const effectiveTime = spotTime;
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

    for (let k = 0; k < count; k++) {
      const item = pool[k];
      const frontDepth = item.frontDepth;
      const backDepth = item.backDepth;
      if (frontDepth <= backDepth) continue;

      const centerDepth = item.centerDepth;
      const fade = centerDepth < 0.606 ? centerDepth * 1.65 : 1;
      const isMissed = item.status === NOTE_MISSED;
      const effLane = item.effLane;
      const pal = isMissed ? MISSED_PALETTE : LANE_PALETTE[effLane];

      const frontScale = halfWidthAtDepth(g, frontDepth) * g.invJudgeHalfW;
      const backScale = halfWidthAtDepth(g, backDepth) * g.invJudgeHalfW;
      const frontElev = 10.5 * frontScale * u;
      const backElev = 9.2 * backScale * u;

      // The puck stands up off the road, so it is set down until the MIDDLE of
      // what you see sits on the note's timing position: centred on the line
      // exactly when it should be struck.
      const rawFrontY = depthToY(g, frontDepth);
      const rawBackY = depthToY(g, backDepth);
      const shift = depthToY(g, centerDepth) - (rawBackY - backElev + rawFrontY) / 2;
      const frontY = rawFrontY + shift;
      const backY = rawBackY + shift;
      const capTopY = backY - backElev;
      const capBotY = frontY - frontElev;

      // Each edge takes the lane's width and centre at the row it is DRAWN on,
      // so the sides run true to the lane dividers instead of drifting outward.
      const laneFrac = (effLane + 0.5) / laneCount;
      const topSpan = halfSpanAtY(g, capTopY);
      const botSpan = halfSpanAtY(g, capBotY);
      const baseSpan = halfSpanAtY(g, frontY);
      const backCx = g.centerX - topSpan + laneFrac * topSpan * 2;
      const frontCx = g.centerX - botSpan + laneFrac * botSpan * 2;
      const baseCx = g.centerX - baseSpan + laneFrac * baseSpan * 2;
      const backHalfW = ((topSpan * 2) / laneCount) * 0.34;
      const frontHalfW = ((botSpan * 2) / laneCount) * 0.35;
      const baseHalfW = ((baseSpan * 2) / laneCount) * 0.34;
      const outlineW = Math.max(0.9, 1.8 * frontScale * u);

      const noteAlpha = stageAlpha * (isMissed ? 0.44 * fade : fade * (0.66 + 0.34 * dimFactor));
      ctx.globalAlpha = noteAlpha;

      // 1) Deck contact shadow
      trapezoidQuadPath(
        ctx,
        backCx - backHalfW * 1.08,
        backCx + backHalfW * 1.08,
        backY,
        baseCx - baseHalfW * 1.09,
        baseCx + baseHalfW * 1.09,
        frontY + 2.5 * frontScale * u
      );
      ctx.fillStyle = 'rgba(5, 6, 9, 0.72)';
      ctx.fill();

      // 2) Front vertical 3D bevel wall
      trapezoidQuadPath(
        ctx,
        frontCx - frontHalfW,
        frontCx + frontHalfW,
        capBotY,
        baseCx - baseHalfW,
        baseCx + baseHalfW,
        frontY
      );
      ctx.fillStyle = pal.frontWall;
      ctx.fill();
      ctx.strokeStyle = '#07090C';
      ctx.lineWidth = outlineW;
      ctx.stroke();

      // 3) Top cap face — ZERO setTransform matrix flushes per note for rock-solid mobile FPS!
      const capH = capBotY - capTopY;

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
      ctx.strokeStyle = '#07090C';
      ctx.lineWidth = outlineW;
      ctx.stroke();

      // 4) Crisp upper specular crest inside top cap
      if (capH > 1.2) {
        const midBackY = capTopY + capH * 0.14;
        const midFrontY = capTopY + capH * 0.44;
        const midBackCx = backCx + (frontCx - backCx) * 0.14;
        const midFrontCx = backCx + (frontCx - backCx) * 0.44;
        trapezoidQuadPath(
          ctx,
          midBackCx - backHalfW * 0.74,
          midBackCx + backHalfW * 0.74,
          midBackY,
          midFrontCx - frontHalfW * 0.76,
          midFrontCx + frontHalfW * 0.76,
          midFrontY
        );
        ctx.fillStyle = 'rgba(255,255,255,0.34)';
        ctx.fill();
      }

      // 5) Non-hue-only affordance: crisp perspective notch mark on chord members
      if (stemIdx.chordIdx[item.noteIdx] !== -1) {
        const notchY = (capTopY + capBotY) * 0.5;
        const notchCx = (backCx + frontCx) * 0.5;
        const notchHalf = (backHalfW + frontHalfW) * 0.18;
        ctx.fillStyle = 'rgba(11, 13, 16, 0.65)';
        ctx.fillRect(
          notchCx - notchHalf,
          notchY - Math.max(0.8, 1.3 * frontScale * u),
          notchHalf * 2,
          Math.max(1.2, 2.6 * frontScale * u)
        );
      }
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Lights the receptor for as long as a sustain runs, and asks for the finger
   * back when one is waiting (after a pause). The look lives in holdFx.ts.
   */
  private drawSustains(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    laneCount: number,
    snap: RenderFrameSnapshot,
    songTime: number,
    dt: number
  ): void {
    if (this.holdMask === 0) return;
    const motion = snap.motion !== false;
    const running = snap.phase === 'playing' && (snap.clockRate ?? 0) > 0;
    const waiting = snap.phase !== 'ended' && (snap.pressedMask & this.holdMask) === 0;
    if (running) {
      this.sustainClock += dt;
      this.sparkClock += dt;
    }
    const spark = motion && running && !waiting && this.sparkClock >= 0.045;
    if (spark) this.sparkClock = 0;
    const frame = { clock: this.sustainClock, waiting, motion };

    for (let lane = 0; lane < laneCount; lane++) {
      if ((this.holdMask & (1 << lane)) === 0) continue;
      const length = Math.max(0.001, this.holdEnd[lane] - this.holdStart[lane]);
      const progress = Math.max(0, Math.min(1, (songTime - this.holdStart[lane]) / length));
      this.holdFx.draw(ctx, g, layout, { lane, progress, tailDepth: this.holdTail[lane] }, frame);
      if (waiting) continue;

      if (running) this.laneGlow[lane] = Math.max(this.laneGlow[lane], 0.55);
      // A thin spray off each end of the blade.
      for (let side = -1; spark && side <= 1; side += 2) {
        const p = this.particles[this.particleCursor];
        this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;
        if (!p.active) this.activeParticleCount++;
        p.active = true;
        p.x = layout.judgeCenters[lane] + side * layout.judgeLaneW * (0.3 + Math.random() * 0.16);
        p.y = g.judgeY;
        p.vx = side * (60 + Math.random() * 150) * Math.max(0.6, g.unitScale);
        p.vy = -(60 + Math.random() * 190) * Math.max(0.6, g.unitScale);
        p.life = 0;
        p.maxLife = 0.2 + Math.random() * 0.18;
        p.size = 3.2 + Math.random() * 2.4;
        p.lane = lane;
        p.isWhite = Math.random() < 0.4;
        p.streak = true;
      }
    }
  }

  private drawEffects(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    dt: number
  ): void {
    // Hit ripples expanding outward with cubic ease-out pop from each receptor trapezoid (zero save/restore!)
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
        const inv = 1 - p;
        const eased = 1 - inv * inv * inv; // cubic ease-out pop
        const backCx = layout.receptorBackCx[r.lane] ?? g.centerX;
        const frontCx = layout.receptorFrontCx[r.lane] ?? g.centerX;
        const laneSlope = (frontCx - backCx) / receptorDy;

        const u = g.unitScale;
        const backY = baseBackY - eased * 6.5 * u;
        const frontY = baseFrontY + eased * 8.0 * u;
        const rBackCx = backCx + laneSlope * (backY - baseBackY);
        const rFrontCx = frontCx + laneSlope * (frontY - baseFrontY);
        const rBackHalfW = backHalfW * (1 + eased * 0.48);
        const rFrontHalfW = frontHalfW * (1 + eased * 0.52);

        trapezoidQuadPath(
          ctx,
          rBackCx - rBackHalfW,
          rBackCx + rBackHalfW,
          backY,
          rFrontCx - rFrontHalfW,
          rFrontCx + rFrontHalfW,
          frontY
        );
        ctx.strokeStyle = laneRgba(r.lane, inv * inv * 0.85);
        ctx.lineWidth = Math.max(1.0, 3.0 * inv * u);
        ctx.stroke();
      }
    }

    // Pooled spark particles with smooth ease-out fade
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
        ctx.fillRect(p.x - half, p.y - half, size, size);
      }
    }

    // Judgement call-out just above the judgment line (zero DOM/React overhead)
    const cue = this.timingCue;
    if (cue.active) {
      cue.life += dt;
      if (cue.life >= cue.maxLife) {
        cue.active = false;
      } else {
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
    this.venueCanvas = null;
    this.deckCanvas = null;
    this.prevDeckCanvas = null;
    this.laneGlowLayers = [];
    this.songIndex = null;
  }
}
