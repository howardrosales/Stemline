import { getLookaheadSec } from '../engine';
import { FlowKeys, flowAt } from '../flow';
import { GamePhase, LaneCount } from '../types';
import { Atmosphere } from './atmosphere';
import { HighwayGeometry, LaneLayoutCache, computeGeometry, computeLaneLayout } from './geometry';
import { HoldFx } from './holdFx';
import { stageDimRgba } from './palette';
import {
  AnyCanvas,
  AnyCanvasCtx,
  SurfaceFactory,
  createFallbackSurface,
} from './paint/canvas';
import { LaneEffects } from './paint/effects';
import { LaneGlowOverlays } from './paint/laneGlow';
import { NO_STATUSES, NoteStatusStore } from './paint/noteStatus';
import { NoteLayer } from './paint/notes';
import { drawJudgmentLine, drawKeyLabels } from './paint/receptors';
import { StageLayers } from './paint/stageLayers';
import { SustainLights } from './paint/sustains';
import { Track } from './paint/track';
import { VisualClock } from './paint/visualClock';
import { warmCanvas } from './paint/warmup';
import type { RenderFrameSnapshot } from './protocol';
import { IDLE_ROAD, RoadImpact } from './roadProgress';
import type { RoadSong } from './roadStyle';
import { Roadside } from './roadside';
import { SceneLights } from './sceneLights';
import type { SongRenderIndex } from './sceneBuilder';
import { VenueTransition } from './venueTransition';

export type { AnyCanvas, AnyCanvasCtx };

/** A paused venue only drifts, and the menu preview needs no more than 60Hz. */
const PAUSED_FRAME_SEC = 1 / 40;
const TITLE_FRAME_SEC = 1 / 75;
/** Frames slower than this while playing count against the effects budget. */
const SLOW_FRAME_SEC = 0.0215;
const SLOW_FRAMES_ALLOWED = 90;

function computeLayouts(g: HighwayGeometry): Record<LaneCount, LaneLayoutCache> {
  return { 4: computeLaneLayout(g, 4), 5: computeLaneLayout(g, 5) };
}

/**
 * Pure, DOM-free Canvas2D / OffscreenCanvas highway renderer.
 * Runs identically inside a Dedicated Web Worker (OffscreenCanvas) or on the main thread.
 * Eliminates per-frame gradient creation, string parsing, full-song scans, and heap churn.
 *
 * This class owns the frame: what is drawn, in which order, and when. The
 * drawing and state for each part of the picture live in ./paint/.
 */
export class HighwayPainter {
  private ctx: AnyCanvasCtx;
  private geom: HighwayGeometry;
  private layouts: Record<LaneCount, LaneLayoutCache>;

  // Parts of the picture
  private layers: StageLayers;
  private laneGlow: LaneGlowOverlays;
  private atmosphere: Atmosphere;
  private sceneLights: SceneLights;
  private road: Roadside;
  private track = new Track();
  private notes = new NoteLayer();
  private effects = new LaneEffects();
  private holdFx: HoldFx;
  private sustains: SustainLights;

  // The song and the run
  private songIndex: SongRenderIndex | null = null;
  private statuses = new NoteStatusStore();
  private flow: FlowKeys | null = null;
  /** This run's scene and lighting cues. */
  private sceneSong: RoadSong | null = null;

  // Time and motion
  private clock = new VisualClock();
  private transition = new VenueTransition();
  private roadClock = 0;
  private duckVisual = 0;

  // Frame scheduling
  /** Something visible changed since the last frame that was painted. */
  private dirty = true;
  private heldDt = 0;
  private slowFrames = 0;
  private pipelineWarmed = false;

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
    createSurface: SurfaceFactory = createFallbackSurface
  ) {
    this.ctx = ctx;
    this.layers = new StageLayers(createSurface);
    this.laneGlow = new LaneGlowOverlays(createSurface);
    this.atmosphere = new Atmosphere(createSurface);
    this.road = new Roadside(createSurface);
    this.sceneLights = new SceneLights(createSurface);
    this.holdFx = new HoldFx(createSurface);
    this.sustains = new SustainLights(this.holdFx, this.effects);
    this.geom = computeGeometry(width, height, dpr);
    this.layouts = computeLayouts(this.geom);
    this.applyCanvasSize();
  }

  // ---- Size and caches -----------------------------------------------------

  private applyCanvasSize(): void {
    const g = this.geom;
    const canvas = this.ctx.canvas;
    canvas.width = Math.max(1, Math.floor(g.w * g.dpr));
    canvas.height = Math.max(1, Math.floor(g.h * g.dpr));
    this.ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

    this.notes.buildGradients(this.ctx, g);
    this.track.buildGradients(this.ctx, g);
    this.layers.markStale();
    this.laneGlow.markStale();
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
    this.layers.cancelFade();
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
    this.layouts = computeLayouts(this.geom);
    this.applyCanvasSize();
  }

  getGeometry(): HighwayGeometry {
    return this.geom;
  }

  dispose(): void {
    this.layers.dispose();
    this.laneGlow.dispose();
    this.songIndex = null;
  }

  // ---- Song, run and events ------------------------------------------------

  /** Section speed-up for the current song (see flow.ts), or null for a steady road. */
  setFlow(flow: FlowKeys | null): void {
    this.flow = flow;
    this.dirty = true;
  }

  setSongIndex(index: SongRenderIndex): void {
    this.songIndex = index;
    this.clock.desync();
    this.dirty = true;
    this.statuses.reset(index);
    // Once, before the first note arrives.
    if (!this.pipelineWarmed) {
      this.pipelineWarmed = true;
      warmCanvas(this.ctx, this.track.duckedRail);
    }
  }

  applySnapshot(snapshot: RenderFrameSnapshot): void {
    const last = this.lastSnapshot;
    // A hit flash, spark or judgement belongs to the part it was played on.
    if (snapshot.activeStem !== last.activeStem) this.effects.clear();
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
    this.clock.follow(snapshot, last);
    this.statuses.apply(snapshot.activeStem, snapshot.fullStatus, snapshot.statusDeltas);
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
    const layout = this.layouts[laneCount as LaneCount] ?? this.layouts[4];
    const cx = layout.judgeCenters[lane] ?? this.geom.centerX;
    this.effects.burst(lane, cx, this.geom.judgeY, isChord);
  }

  /**
   * Shows the judgement (Pocket / Tight / Early / Late / Miss) just above the
   * judgment line, with a notch marking where inside the window the tap landed.
   */
  showTimingFeedback(deltaSec: number, isMiss: boolean): void {
    if (this.effects.showTiming(deltaSec, isMiss)) this.dirty = true;
  }

  flare(): void {
    this.dirty = true;
    this.atmosphere.flare();
  }

  // ---- Scheduling ----------------------------------------------------------

  /** Something is animating by itself, with no help from new snapshots. */
  private isAnimating(): boolean {
    return (
      this.effects.busy ||
      this.transition.busy ||
      this.layers.fading ||
      this.atmosphere.busy ||
      this.road.busy
    );
  }

  isIdle(phase: GamePhase = this.lastSnapshot.phase): boolean {
    if (phase === 'paused' && this.lastSnapshot.motion !== false) return false;
    if (phase !== 'paused' && phase !== 'ended') return false;
    if (this.isAnimating()) return false;
    // The duck dim has to finish fading out as well.
    if (Math.abs(this.duckVisual) > 0.005) return false;
    return this.effects.settled;
  }

  /** How long a frame may be put off when nothing has changed on the chart. */
  private frameInterval(): number {
    const phase = this.lastSnapshot.phase;
    if (phase === 'title') return TITLE_FRAME_SEC;
    if (phase !== 'paused') return 0;
    return this.isAnimating() ? 0 : PAUSED_FRAME_SEC;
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

  // ---- The frame -----------------------------------------------------------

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

    if (snapshotOverride) {
      this.lastSnapshot = snapshotOverride;
      this.clock.markSnapshot();
    }
    const snap = this.lastSnapshot;
    const song = this.songIndex;
    const isTitle = snap.phase === 'title';

    this.easeDuck(dt, snap);
    this.clock.tick(dt, snap);
    this.effects.decay(dt);
    const songTime = this.clock.displayTime(dt, snap, song);

    // The player's speed is the baseline; the song's sections lean on it. Judging
    // never sees this: a note reaches the line at its own time whatever the speed.
    const flow = isTitle ? 1 : flowAt(this.flow, songTime);
    const lookahead = getLookaheadSec(snap.scrollSpeed * flow) * this.geom.lookaheadScale;

    this.drawScene(snap, song, songTime, lookahead, dt);
    this.drawRoadMarkings(snap);
    if (song) this.drawPlayfield(snap, song, songTime, lookahead, dt);
  }

  /** Framerate-independent exponential ease for silky 60/90/120Hz motion. */
  private easeDuck(dt: number, snap: RenderFrameSnapshot): void {
    const target = snap.phase === 'playing' && snap.ducked ? 1 : 0;
    this.duckVisual += (target - this.duckVisual) * (1 - Math.exp(-dt * 11));
    if (Math.abs(target - this.duckVisual) < 0.002) this.duckVisual = target;
  }

  /** Venue, road deck and roadside: everything that is scenery. */
  private drawScene(
    snap: RenderFrameSnapshot,
    song: SongRenderIndex | null,
    songTime: number,
    lookahead: number,
    dt: number
  ): void {
    const ctx = this.ctx;
    const g = this.geom;
    const { laneCount } = snap;
    const layout = this.layouts[laneCount];
    const isTitle = snap.phase === 'title';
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
    this.layers.ensureVenue(g, venue);
    this.layers.ensureDeck(g, laneCount, layout, venueStem, this.lastSnapshot.motion !== false);
    this.laneGlow.ensure(g, laneCount, layout);
    this.track.ensureTint(ctx, g, venueStem);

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
    const pulse = beatMoving && song ? this.clock.beatPulse(song, snap) : 0;
    this.atmosphere.update(dt, ambientMoving);
    if (ambientMoving) this.roadClock += dt;

    const roadFrame = {
      songTime,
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
    this.layers.drawVenue(ctx, g, shaking);
    this.atmosphere.draw(ctx, g, venueStem, {
      energy: Math.min(1, this.road.energy),
      pulse,
    });
    if (venue.scene) {
      this.sceneLights.draw(ctx, g, venueStem, venue.scene, venue.chapters, {
        // The menu shows the lighting the song opens with: what Play will look like.
        songTime: isTitle ? 0 : Math.max(0, songTime),
        clock: this.roadClock,
        pulse,
        motion,
        presence: 1 - 0.6 * this.duckVisual,
      });
    }
    this.road.drawBackdrop(ctx, g, venueStem, roadFrame);
    if (shaking) ctx.restore();
    if (veil > 0.004) this.layers.drawVeil(ctx, g, snap.activeStem, sceneNow, veil);

    // 2. GROUND: the deck, then the kerbs and roadside attached to its edges.
    this.layers.drawDeck(ctx, g, dt);
    roadFrame.presence *= 1 - veil;
    this.road.draw(ctx, g, venueStem, roadFrame);
  }

  /** Lane glow, outer rails and the duck dim. Drawn with or without a song. */
  private drawRoadMarkings(snap: RenderFrameSnapshot): void {
    const ctx = this.ctx;
    const g = this.geom;
    this.laneGlow.draw(ctx, snap.laneCount, snap.pressedMask, this.effects.laneGlow);
    this.track.drawRails(ctx, g, this.duckVisual, this.road.energy);

    // Subtle global stage dim when active stem is ducked
    if (this.duckVisual > 0.01) {
      ctx.fillStyle = stageDimRgba(0.38 * this.duckVisual);
      ctx.fillRect(0, 0, g.w, g.h);
    }
  }

  /** What the player reads and hits: grid, receptors, notes and feedback. */
  private drawPlayfield(
    snap: RenderFrameSnapshot,
    song: SongRenderIndex,
    songTime: number,
    lookahead: number,
    dt: number
  ): void {
    const ctx = this.ctx;
    const g = this.geom;
    const { laneCount, pressedMask, activeStem } = snap;
    const layout = this.layouts[laneCount];
    const isTitle = snap.phase === 'title';

    this.track.drawGrid(ctx, g, song, songTime, lookahead);
    drawJudgmentLine(ctx, g, layout, laneCount, pressedMask, this.duckVisual, this.effects);

    // The menu preview shows every note pending, and faded back.
    this.notes.draw(ctx, g, {
      stem: song.stems[activeStem],
      statuses: isTitle ? NO_STATUSES : this.statuses.statusFor(activeStem),
      dropped: isTitle ? NO_STATUSES : this.statuses.droppedFor(activeStem),
      songTime,
      lookahead,
      laneCount,
      nativeLaneCount: song.nativeLaneCount,
      duckVisual: isTitle ? 0.25 : this.duckVisual,
      stageAlpha: isTitle ? 0.42 : 1.0,
      isTitle,
    });

    if (!isTitle) {
      this.sustains.draw(ctx, g, layout, laneCount, this.notes.holds, snap, songTime, dt);
    }
    this.effects.draw(ctx, g, layout, dt);

    // Key labels beneath receptors on desktop
    if (!g.isCompact) drawKeyLabels(ctx, g, layout, laneCount, pressedMask);
  }
}
