import { getLookaheadSec } from '../engine';
import { FlowKeys, flowAt } from '../flow';
import { GamePhase, SPATIAL_STEM_ORDER, StemId } from '../types';
import { Footlights } from './footlights';
import { HighwayGeometry, LaneLayoutCache, computeGeometry, computeLaneLayout } from './geometry';
import { HoldFx } from './holdFx';
import { stageDimRgba } from './palette';
import { AbsorbPool, isFreshStrike } from './paint/absorb';
import {
  AnyCanvas,
  AnyCanvasCtx,
  SurfaceFactory,
  createFallbackSurface,
} from './paint/canvas';
import { LaneEffects } from './paint/effects';
import { LaneGlowOverlays } from './paint/laneGlow';
import { GuitarBoard } from './paint/guitarBoard';
import { Kerbs } from './paint/kerbs';
import { NO_STATUSES, NoteStatusStore } from './paint/noteStatus';
import { NoteLayer } from './paint/notes';
import { drawJudgmentLine, drawKeyLabels } from './paint/receptors';
import { StageLayers } from './paint/stageLayers';
import { StrikePulse } from './paint/strike';
import { MotionFrame, StemMotionFx } from './paint/stemMotion';
import type { StemMotionSet } from '../../model/stemMotion';
import { SustainLights } from './paint/sustains';
import { Track } from './paint/track';
import { VisualClock } from './paint/visualClock';
import { warmCanvas } from './paint/warmup';
import type { RenderFrameSnapshot } from './protocol';
import { IDLE_ROAD, MAX_ROAD_LEVEL, RoadImpact } from './roadProgress';
import type { RoadSong } from './roadStyle';
import type { SongRenderIndex } from './sceneBuilder';
import { MOODS, zoneTargets } from './stageModel';
import { StageShow } from './stageShow';

export type { AnyCanvas, AnyCanvasCtx };

/** A paused stage only sways, and the menu preview needs no more than 60Hz. */
const PAUSED_FRAME_SEC = 1 / 40;
const TITLE_FRAME_SEC = 1 / 75;
/** Frames slower than this while playing count against the effects budget. */
const SLOW_FRAME_SEC = 0.0215;
const SLOW_FRAMES_ALLOWED = 90;
/** Until a song arrives, no zone wears gold. */
const NO_GOLD = { drums: false, bass: false, guitar: false, piano: false };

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
  private layout: LaneLayoutCache;

  // Parts of the picture
  private layers: StageLayers;
  private laneGlow: LaneGlowOverlays;
  private stage: StageShow;
  private road: Footlights;
  private zoneGoals: number[] = [];
  private track = new Track();
  private strikePulse = new StrikePulse();
  /** 1 on the beat, decaying; 0 while the room is still. */
  private beat = 0;
  private kerbs = new Kerbs();
  private board: GuitarBoard;
  private notes = new NoteLayer();
  private effects = new LaneEffects();
  private absorbing = new AbsorbPool();
  private holdFx: HoldFx;
  private sustains: SustainLights;
  private stemFx: StemMotionFx;
  /** Reused every frame. */
  private motionFrame: MotionFrame = {
    stem: 'drums',
    songTime: 0,
    fullBand: false,
    presence: 1,
    lowDetail: false,
    dt: 0,
    status: NO_STATUSES,
  };

  // The song and the run
  private songIndex: SongRenderIndex | null = null;
  private statuses = new NoteStatusStore();
  private flow: FlowKeys | null = null;
  /** The song's room and trim. */
  private stageSong: RoadSong | null = null;

  // Time and motion
  private clock = new VisualClock();
  private roadClock = 0;
  private duckVisual = 0;

  // Frame scheduling
  /** Something visible changed since the last frame that was painted. */
  private dirty = true;
  private heldDt = 0;
  private heldElapsed = 0;
  private slowFrames = 0;
  private pipelineWarmed = false;

  // Remember latest snapshot so worker rAF can animate smoothly between main-thread updates
  private lastSnapshot: RenderFrameSnapshot = {
    phase: 'title',
    activeStem: 'drums',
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
    this.stage = new StageShow(createSurface);
    this.road = new Footlights(createSurface);
    this.holdFx = new HoldFx(createSurface);
    this.sustains = new SustainLights(this.holdFx, this.effects);
    this.stemFx = new StemMotionFx(createSurface);
    this.board = new GuitarBoard(createSurface);
    this.geom = computeGeometry(width, height, dpr);
    this.layout = computeLaneLayout(this.geom);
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
    this.kerbs.buildGradients(this.ctx, g);
    this.board.buildGradients(this.ctx, g);
    this.layers.markStale();
    this.strikePulse.markStale();
    this.laneGlow.markStale();
    this.dirty = true;
  }

  /**
   * Rebuilds everything painted ahead of time. Phones throw canvas memory away
   * in the background; without this the stage or road can come back blank.
   */
  invalidate(): void {
    this.stage.invalidate();
    this.road.invalidate();
    this.holdFx.invalidate();
    this.stemFx.invalidate();
    this.board.invalidate();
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
    this.layout = computeLaneLayout(this.geom);
    this.applyCanvasSize();
  }

  getGeometry(): HighwayGeometry {
    return this.geom;
  }

  dispose(): void {
    this.layers.dispose();
    this.laneGlow.dispose();
    this.stage.dispose();
    this.songIndex = null;
  }

  // ---- Song, run and events ------------------------------------------------

  /** Section speed-up for the current song (see flow.ts), or null for a steady road. */
  setFlow(flow: FlowKeys | null): void {
    this.flow = flow;
    this.dirty = true;
  }

  /** Loudness and hits of the song's parts (see paint/stemMotion.ts). */
  setStemMotion(motion: StemMotionSet | null): void {
    this.stemFx.setMotion(motion);
    this.dirty = true;
  }

  setSongIndex(index: SongRenderIndex): void {
    this.songIndex = index;
    this.stemFx.setChart(index.stems);
    this.clock.desync();
    this.dirty = true;
    this.statuses.reset(index);
    this.absorbing.clear();
    // Once, before the first note arrives.
    if (!this.pipelineWarmed) {
      this.pipelineWarmed = true;
      warmCanvas(this.ctx, this.kerbs.duckedRail);
    }
  }

  applySnapshot(snapshot: RenderFrameSnapshot): void {
    const last = this.lastSnapshot;
    // A hit flash, spark or judgement belongs to the part it was played on.
    if (snapshot.activeStem !== last.activeStem) {
      this.effects.clear();
      this.absorbing.clear();
    }
    // The road is only sent when it changes; keep the one already in hand.
    if (snapshot.road === undefined) snapshot.road = last.road;
    if (
      snapshot.phase !== last.phase ||
      snapshot.activeStem !== last.activeStem ||
      snapshot.scrollSpeed !== last.scrollSpeed ||
      snapshot.songTime !== last.songTime ||
      snapshot.pressedMask !== last.pressedMask ||
      snapshot.ducked !== last.ducked ||
      snapshot.motion !== last.motion ||
      snapshot.reactive !== last.reactive ||
      snapshot.road !== last.road ||
      snapshot.fullStatus ||
      snapshot.statusDeltas
    ) {
      this.dirty = true;
    }
    this.lastSnapshot = snapshot;
    this.clock.follow(snapshot, last);
    this.takeInStruck(snapshot);
    this.statuses.apply(snapshot.activeStem, snapshot.fullStatus, snapshot.statusDeltas);
  }

  /** Notes this snapshot reports as struck. Read before the statuses move on. */
  private takeInStruck(snapshot: RenderFrameSnapshot): void {
    const deltas = snapshot.statusDeltas;
    // A full copy is a switch or a fresh start, never a hit.
    if (!deltas || snapshot.fullStatus || snapshot.phase === 'title') return;
    const statuses = this.statuses.statusFor(snapshot.activeStem);
    for (let i = 0; i < deltas.length; i += 2) {
      const idx = deltas[i];
      if (idx >= 0 && idx < statuses.length && isFreshStrike(statuses[idx], deltas[i + 1])) {
        this.absorbing.add(idx);
      }
    }
  }

  setRoadSong(song: RoadSong | null): void {
    this.dirty = true;
    this.road.setSong(song);
    this.stageSong = song;
  }

  roadImpact(impact: RoadImpact): void {
    this.dirty = true;
    if (this.lastSnapshot.motion !== false) this.road.impact(impact);
  }

  spawnHitBurst(lane: number): void {
    this.dirty = true;
    if (this.lastSnapshot.motion !== false) this.road.hit(lane);
    const cx = this.layout.judgeCenters[lane] ?? this.geom.centerX;
    this.effects.burst(lane, cx, this.geom.judgeY);
  }

  /**
   * Shows the judgement (Pocket / Tight / Early / Late / Miss) just above the
   * judgment line, with a notch marking where inside the window the tap landed.
   */
  showTimingFeedback(deltaSec: number, isMiss: boolean): void {
    if (this.effects.showTiming(deltaSec, isMiss)) this.dirty = true;
  }

  flare(stem?: StemId): void {
    this.dirty = true;
    this.stage.flare(stem);
  }

  // ---- Scheduling ----------------------------------------------------------

  /** Something is animating by itself, with no help from new snapshots. */
  private isAnimating(): boolean {
    return (
      this.effects.busy ||
      this.absorbing.busy ||
      this.layers.fading ||
      this.stage.busy ||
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
    if (this.stage.lowDetail || dt > 0.1) return;
    this.slowFrames = Math.max(0, this.slowFrames + (dt > SLOW_FRAME_SEC ? 1 : -0.5));
    if (this.slowFrames > SLOW_FRAMES_ALLOWED) {
      this.stage.lowDetail = true;
    }
  }

  // ---- The frame -----------------------------------------------------------

  /**
   * `frameDt` drives the effects and may be capped. `timing` places the frame on
   * the real timeline for the song clock: its time, and the uncapped time since
   * the last one.
   */
  render(
    frameDt: number,
    snapshotOverride?: RenderFrameSnapshot,
    timing?: { at?: number; elapsed?: number }
  ): void {
    this.heldDt += frameDt;
    this.heldElapsed += timing?.elapsed ?? frameDt;
    if (!this.dirty && !snapshotOverride && this.heldDt < this.frameInterval()) return;
    // Time held back by a skipped frame is paid out here, so nothing slows down.
    const dt = this.heldDt;
    this.heldDt = 0;
    const elapsed = this.heldElapsed;
    this.heldElapsed = 0;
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
    this.absorbing.advance(dt);
    const songTime = this.clock.displayTime(elapsed, snap, song, timing?.at);

    // The player's speed is the baseline; the song's sections lean on it. Judging
    // never sees this: a note reaches the line at its own time whatever the speed.
    const flow = isTitle ? 1 : flowAt(this.flow, songTime);
    const lookahead = getLookaheadSec(snap.scrollSpeed * flow) * this.geom.lookaheadScale;

    this.drawScene(snap, song, songTime, lookahead, dt);
    this.drawRoadMarkings(snap, songTime, lookahead);
    if (song) this.drawPlayfield(snap, song, songTime, lookahead, dt);
  }

  /** Framerate-independent exponential ease for silky 60/90/120Hz motion. */
  private easeDuck(dt: number, snap: RenderFrameSnapshot): void {
    const target = snap.phase === 'playing' && snap.ducked ? 1 : 0;
    this.duckVisual += (target - this.duckVisual) * (1 - Math.exp(-dt * 11));
    if (Math.abs(target - this.duckVisual) < 0.002) this.duckVisual = target;
  }

  /** Stage, road deck and footlights: everything that is scenery. */
  private drawScene(
    snap: RenderFrameSnapshot,
    song: SongRenderIndex | null,
    songTime: number,
    lookahead: number,
    dt: number
  ): void {
    const ctx = this.ctx;
    const g = this.geom;
    const layout = this.layout;
    const isTitle = snap.phase === 'title';
    const motion = snap.motion !== false;
    const stem = snap.activeStem;
    const dressing = this.stageSong;

    this.stage.ensure(g, dressing?.mood ?? MOODS[0], dressing?.gold ?? NO_GOLD);
    this.layers.ensureDeck(g, layout, stem, motion);
    this.laneGlow.ensure(g, layout);
    this.track.ensureTint(stem);

    // The menu preview always shows an idle stage, not the last run's.
    const road = isTitle ? IDLE_ROAD : (snap.road ?? IDLE_ROAD);
    this.stage.update(
      dt,
      stem,
      zoneTargets(stem, road.locked, road.fullBand, this.zoneGoals),
      motion,
      road.level / MAX_ROAD_LEVEL
    );
    this.road.setSignals(road);
    this.road.update(dt, motion);

    // The lights keep swaying while paused and through countdowns, when the chart
    // is held still (clockRate 0). The beat pulse stays quiet until playback resumes.
    const ambientMoving = motion && snap.phase !== 'ended';
    const beatMoving = motion && (isTitle || (snap.phase === 'playing' && (snap.clockRate ?? 0) > 0));
    const pulse = beatMoving && song ? this.clock.beatPulse(song, snap) : 0;
    if (ambientMoving) this.roadClock += dt;
    this.beat = pulse;

    // 1. The stage behind everything.
    this.stage.draw(ctx, g, {
      stem,
      fullBand: road.fullBand,
      pulse,
      clock: this.roadClock,
      presence: 1 - 0.35 * this.duckVisual,
      motion,
    });

    // 2. The part's own movement, behind the road so it never covers a note.
    const reacting =
      motion &&
      snap.reactive !== false &&
      song !== null &&
      (snap.phase === 'playing' || snap.phase === 'paused');
    const frame = this.motionFrame;
    if (reacting) {
      frame.stem = stem;
      frame.songTime = songTime;
      frame.fullBand = road.fullBand;
      // The duck dim lifts on pause; a part cut by a miss stays still there.
      frame.presence = snap.phase === 'paused' && snap.ducked ? 0 : 1 - this.duckVisual;
      frame.lowDetail = this.stage.lowDetail;
      frame.dt = dt;
      frame.status = this.statuses.statusFor(stem);
      this.stemFx.drawBehind(ctx, g, frame);
    }

    // 3. The deck, then the lamps and crowd attached to its edges.
    this.layers.drawDeck(ctx, g, dt);
    // The guitar's neck moves, so it is laid over the cached deck each frame.
    this.board.draw(ctx, g, {
      songTime,
      grainTime: motion ? songTime : 0,
      lookahead,
      song: isTitle ? null : song,
      weight: this.layers.weights[SPATIAL_STEM_ORDER.indexOf('guitar')],
      pressedMask: snap.pressedMask,
      laneGlow: this.effects.laneGlow,
      clock: this.roadClock,
      lowDetail: this.stage.lowDetail,
    });
    this.road.draw(ctx, g, stem, {
      songTime,
      lookahead,
      clock: this.roadClock,
      pulse,
      presence: (1 - 0.7 * this.duckVisual) * (isTitle ? 0.7 : 1),
      motion,
    });
    if (reacting) this.stemFx.drawEdges(ctx, g, frame);
  }

  /** Lane glow, the material's kerbs and the duck dim. Drawn with or without a song. */
  private drawRoadMarkings(snap: RenderFrameSnapshot, songTime: number, lookahead: number): void {
    const ctx = this.ctx;
    const g = this.geom;
    this.laneGlow.draw(ctx, snap.pressedMask, this.effects.laneGlow);
    const dressing = this.stageSong;
    this.kerbs.draw(ctx, g, this.layers.weights, {
      // With motion off the kerbs are held still, like the rest of the stage.
      songTime: snap.motion !== false ? songTime : 0,
      lookahead,
      beatSec: dressing?.beatSec ?? 0.5,
      firstBeat: dressing?.firstBeat ?? 0,
      duck: this.duckVisual,
      energy: this.road.energy,
      lowDetail: this.stage.lowDetail,
      song: snap.motion !== false ? this.songIndex : null,
    });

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
    const { pressedMask, activeStem } = snap;
    const layout = this.layout;
    const isTitle = snap.phase === 'title';

    // On guitar the frets are the beat lines (guitarBoard.ts). The menu preview
    // has no frets, so it keeps the plain grid.
    if (activeStem !== 'guitar' || isTitle) {
      this.track.drawGrid(ctx, g, song, songTime, lookahead);
    }
    if (!isTitle && !this.stage.lowDetail) {
      this.strikePulse.draw(ctx, g, activeStem, this.beat * (1 - this.duckVisual));
    }
    drawJudgmentLine(ctx, g, layout, activeStem, pressedMask, this.duckVisual, this.effects);

    // The menu preview shows every note pending, and faded back.
    this.notes.draw(ctx, g, {
      part: activeStem,
      layout,
      pressedMask,
      stem: song.stems[activeStem],
      statuses: isTitle ? NO_STATUSES : this.statuses.statusFor(activeStem),
      dropped: isTitle ? NO_STATUSES : this.statuses.droppedFor(activeStem),
      songTime,
      lookahead,
      duckVisual: isTitle ? 0.25 : this.duckVisual,
      stageAlpha: isTitle ? 0.42 : 1.0,
      isTitle,
    });

    if (!isTitle) {
      this.sustains.draw(ctx, g, layout, this.notes.holds, snap, songTime, dt);
    }
    this.effects.draw(ctx, g, layout, activeStem, dt);
    this.notes.drawStruck(ctx, g, this.absorbing, snap.motion !== false);

    // Key labels beneath receptors on desktop
    if (!g.isCompact) drawKeyLabels(ctx, g, layout, activeStem, pressedMask);
  }
}
