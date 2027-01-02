import InlineRenderWorker from './rendering/worker.ts?worker&inline';
import { EngineState, SPATIAL_STEM_ORDER, StemId } from './types';
import {
  HighwayGeometry,
  computeGeometry,
  mapScreenToLane,
} from './rendering/geometry';
import { HighwayPainter } from './rendering/painter';
import {
  RenderFrameSnapshot,
  WorkerInMessage,
  WorkerOutMessage,
  statusStringToCode,
} from './rendering/protocol';
import {
  SongRenderIndex,
  buildSongRenderIndex,
  serializeSongForWorker,
} from './rendering/sceneBuilder';
import { IDLE_ROAD, RoadImpact, RoadSignals } from './rendering/roadProgress';
import type { RoadSong } from './rendering/roadStyle';
import { glide, snapshotCanvas } from './layoutGlide';
import type { StemMotionSet } from '../model/stemMotion';
import type { FlowKeys } from './flow';

function canUseOffscreenWorker(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof Worker === 'undefined') return false;
  if (typeof OffscreenCanvas === 'undefined') return false;
  if (typeof HTMLCanvasElement === 'undefined') return false;
  if (!('transferControlToOffscreen' in HTMLCanvasElement.prototype)) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('render') === 'main') return false;
  } catch {
    // ignore URL parsing errors in non-standard contexts
  }
  return true;
}

/** Largest backing store drawn, in pixels: about 1440p and a half. */
const MAX_CANVAS_PIXELS = 5_000_000;

/**
 * Backing-store scale. Phones keep their usual 2x; only very large, dense screens
 * (4K and the like) are eased down, where the extra pixels cannot be seen but
 * still have to be filled every frame.
 */
function renderScale(w: number, h: number): number {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const budget = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, w * h));
  // Never below 1: the geometry clamps there, and a scale it cannot hold would
  // look like a change at every window resize (a zoomed-out browser).
  return Math.max(1, Math.min(dpr, budget));
}

/**
 * Decoupled highway renderer facade.
 * Automatically offloads Canvas2D rendering to a Dedicated Web Worker using OffscreenCanvas
 * when supported, with seamless fallback to the identical HighwayPainter on the main thread.
 * Sends compact note-status deltas; object-reference checks keep steady frames O(1).
 */
export class HighwayRenderer {
  private canvas: HTMLCanvasElement;
  private resizeObserver: ResizeObserver | null = null;
  private geom: HighwayGeometry;

  private worker: Worker | null = null;
  private painter: HighwayPainter | null = null;

  private songIndex: SongRenderIndex | null = null;
  private lastSong: EngineState['song'] | null = null;
  private lastStatusRefs: Record<StemId, Record<string, string> | null> = {
    drums: null,
    bass: null,
    guitar: null,
    piano: null,
  };
  private statusMirrors: Record<StemId, Uint8Array> = {
    drums: new Uint8Array(0),
    bass: new Uint8Array(0),
    guitar: new Uint8Array(0),
    piano: new Uint8Array(0),
  };
  private lastFrameSignature = '';
  private road: RoadSignals = IDLE_ROAD;
  /** The road object the painter already holds, so it is not copied every frame. */
  private sentRoad: RoadSignals | null = null;
  private roadKey = '';
  private roadSongSource: ((song: EngineState['song']) => RoadSong) | null = null;
  private flowSource: ((song: EngineState['song']) => FlowKeys | null) | null = null;
  private motion = true;
  private reactive = true;
  private stemMotion: StemMotionSet | null = null;
  private needsWakeDraw = true;
  /** The last song time read while the clock ran, and when. */
  private reading = { songTime: Number.NaN, at: 0, running: false };
  private mode: 'worker' | 'main';
  private cachedRectLeft = 0;
  private cachedRectTop = 0;
  private rectDirty = true;
  private host: HTMLElement;
  /** Where the highway sat at its last layout; a glide starts from here. */
  private boxLeft = 0;
  private boxTop = 0;
  private endGlide: (() => void) | null = null;
  private onRectInvalidate = () => {
    this.rectDirty = true;
  };
  private onWindowResize = () => {
    this.rectDirty = true;
    // Zoom or a move to another screen changes the scale without resizing the host.
    if (renderScale(this.geom.w, this.geom.h) !== this.geom.dpr) this.resize(this.geom.w, this.geom.h);
  };

  constructor(host: HTMLElement) {
    this.host = host;
    this.boxLeft = host.offsetLeft;
    this.boxTop = host.offsetTop;
    this.canvas = this.createCanvas();
    host.appendChild(this.canvas);

    const w = host.clientWidth || window.innerWidth || 1;
    const h = host.clientHeight || window.innerHeight || 1;
    const dpr = renderScale(w, h);
    this.geom = computeGeometry(w, h, dpr);

    if (canUseOffscreenWorker()) {
      let worker: Worker | null = null;
      try {
        // Instantiate Worker BEFORE transferControlToOffscreen so a blocked module worker
        // leaves the HTMLCanvasElement untouched for the main-thread fallback context.
        // Single-file preview builds (VITE_INLINE_WORKER=true) cannot load a separate worker file.
        worker =
          import.meta.env.VITE_INLINE_WORKER === 'true'
            ? new InlineRenderWorker()
            : new Worker(new URL('./rendering/worker.ts', import.meta.url), { type: 'module' });
        const offscreen = this.canvas.transferControlToOffscreen();
        const initMsg: WorkerInMessage = {
          type: 'init',
          canvas: offscreen,
          width: w,
          height: h,
          dpr,
        };
        worker.postMessage(initMsg, [offscreen]);
        this.worker = worker;
        this.mode = 'worker';
        this.watchWorkerStart(worker);
      } catch {
        worker?.terminate();
        this.worker = null;
        this.mode = 'main';
      }
    } else {
      this.mode = 'main';
    }

    if (this.mode === 'main') this.startMainPainter();

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onWindowResize, { passive: true });
      window.addEventListener('scroll', this.onRectInvalidate, { passive: true });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            this.boxLeft = host.offsetLeft;
            this.boxTop = host.offsetTop;
            this.resize(width, height);
          }
        }
      });
      this.resizeObserver.observe(host);
    }
  }

  private createCanvas(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.setAttribute('data-testid', 'highway-canvas');
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.touchAction = 'none';
    return canvas;
  }

  private startMainPainter(): void {
    const ctx = this.canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D | null;
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    const { w, h, dpr } = this.geom;
    this.painter = new HighwayPainter(ctx, w, h, dpr);
    this.painter.setStemMotion(this.stemMotion);
    this.canvas.addEventListener('contextrestored', () => {
      this.painter?.invalidate();
      this.needsWakeDraw = true;
      this.lastFrameSignature = '';
    });
  }

  /**
   * A worker that cannot load (missing file, blocked by policy) only says so
   * later, after the canvas has been handed over, which left the highway black.
   * Swap in a fresh canvas and draw on this thread instead.
   */
  private watchWorkerStart(worker: Worker): void {
    let ready = false;
    const fallBack = () => {
      if (ready || this.worker !== worker) return;
      worker.terminate();
      this.worker = null;
      this.mode = 'main';
      const fresh = this.createCanvas();
      this.canvas.replaceWith(fresh);
      this.canvas = fresh;
      this.rectDirty = true;
      this.startMainPainter();
      // Everything the worker was told has to be said again.
      this.songIndex = null;
      this.lastSong = null;
      this.sentRoad = null;
      this.needsWakeDraw = true;
      this.lastFrameSignature = '';
    };
    worker.onerror = fallBack;
    worker.onmessage = (ev: MessageEvent<WorkerOutMessage>) => {
      if (ev.data.type === 'ready') ready = true;
      else fallBack();
    };
  }

  getElement(): HTMLCanvasElement {
    return this.canvas;
  }

  getRenderMode(): 'worker' | 'main' {
    return this.mode;
  }

  /**
   * Call right after the host element was given a new place or size, before
   * the browser paints. Lays the highway out again and, when `animate` is set,
   * glides it there from where it was.
   */
  relayout(animate: boolean): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w <= 0 || h <= 0) return;
    const from = { left: this.boxLeft, top: this.boxTop, geom: this.geom };
    const left = this.host.offsetLeft;
    const top = this.host.offsetTop;
    this.boxLeft = left;
    this.boxTop = top;
    this.rectDirty = true;
    const moved =
      Math.abs(left - from.left) >= 1 ||
      Math.abs(top - from.top) >= 1 ||
      Math.abs(w - from.geom.w) >= 1 ||
      Math.abs(h - from.geom.h) >= 1;
    if (!moved) return;
    this.endGlide?.();
    this.endGlide = null;
    // The still must be taken before the resize blanks the canvas.
    const still = animate ? snapshotCanvas(this.canvas, from.geom) : null;
    this.resize(w, h);
    if (still) {
      this.endGlide = glide(this.host, this.canvas, still, from, { left, top, geom: this.geom });
    }
  }

  private resize(w: number, h: number): void {
    const dpr = renderScale(w, h);
    if (
      Math.abs(w - this.geom.w) < 0.5 &&
      Math.abs(h - this.geom.h) < 0.5 &&
      dpr === this.geom.dpr
    ) {
      return;
    }
    this.geom = computeGeometry(w, h, dpr);
    this.rectDirty = true;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
    if (this.worker) {
      const msg: WorkerInMessage = { type: 'resize', width: w, height: h, dpr };
      this.worker.postMessage(msg);
    } else {
      this.painter?.resize(w, h, dpr);
    }
  }

  /**
   * Whole-column input mapping: tap anywhere vertically inside a lane column.
   * Uses cached bounding rect to avoid synchronous layout reflow on every touch tap.
   */
  screenToLane(clientX: number, clientY: number): number {
    if (this.rectDirty) {
      // The host, not the canvas: the canvas is transformed while it glides.
      const rect = this.host.getBoundingClientRect();
      this.cachedRectLeft = rect.left;
      this.cachedRectTop = rect.top;
      this.rectDirty = false;
    }
    return mapScreenToLane(
      this.geom,
      clientX - this.cachedRectLeft,
      clientY - this.cachedRectTop
    );
  }

  spawnHitBurst(lane: number): void {
    this.needsWakeDraw = true;
    if (this.worker) {
      const msg: WorkerInMessage = { type: 'burst', lane };
      this.worker.postMessage(msg);
    } else {
      this.painter?.spawnHitBurst(lane);
    }
  }

  showTimingFeedback(deltaSec: number, isMiss: boolean): void {
    this.needsWakeDraw = true;
    if (this.worker) {
      const msg: WorkerInMessage = { type: 'timing', deltaSec, isMiss };
      this.worker.postMessage(msg);
    } else {
      this.painter?.showTimingFeedback(deltaSec, isMiss);
    }
  }

  /** How far the current run has built the road. */
  setRoad(road: RoadSignals): void {
    // RoadProgress hands back the same object until something visibly changes.
    if (this.road === road) return;
    this.road = road;
    this.roadKey = Object.values(road).join(',');
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
  }

  /** A milestone: send a wave of light up the footlights. */
  roadImpact(impact: RoadImpact): void {
    if (!this.motion) return;
    this.needsWakeDraw = true;
    if (this.worker) {
      this.worker.postMessage({ type: 'impact', impact } satisfies WorkerInMessage);
    } else {
      this.painter?.roadImpact(impact);
    }
  }

  /** The section speed-up for a song; asked again whenever it or the setting changes. */
  setFlowSource(source: (song: EngineState['song']) => FlowKeys | null): void {
    this.flowSource = source;
    this.refreshFlow();
  }

  refreshFlow(): void {
    if (!this.flowSource || !this.lastSong) return;
    const flow = this.flowSource(this.lastSong);
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
    if (this.worker) {
      this.worker.postMessage({ type: 'flow', flow } satisfies WorkerInMessage);
    } else {
      this.painter?.setFlow(flow);
    }
  }

  /** How to dress the stage for a song; asked again whenever the song or its history changes. */
  setRoadSongSource(source: (song: EngineState['song']) => RoadSong): void {
    this.roadSongSource = source;
    this.refreshRoadSong();
  }

  refreshRoadSong(): void {
    if (!this.roadSongSource || !this.lastSong) return;
    const song = this.roadSongSource(this.lastSong);
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
    if (this.worker) {
      this.worker.postMessage({ type: 'roadSong', song } satisfies WorkerInMessage);
    } else {
      this.painter?.setRoadSong(song);
    }
  }

  setMotion(motion: boolean): void {
    if (this.motion === motion) return;
    this.motion = motion;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
  }

  /** Whether the stage moves with the music. */
  setReactive(reactive: boolean): void {
    if (this.reactive === reactive) return;
    this.reactive = reactive;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
  }

  /** The song's loudness and hits; safe to call every frame, sent only when new. */
  setStemMotion(motion: StemMotionSet | null): void {
    if (this.stemMotion === motion) return;
    this.stemMotion = motion;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';
    if (this.worker) {
      this.worker.postMessage({ type: 'stemMotion', motion } satisfies WorkerInMessage);
    } else {
      this.painter?.setStemMotion(motion);
    }
  }

  /** A swell of light on one stem's zone, or on the whole stage. */
  flare(stem?: StemId): void {
    if (!this.motion) return;
    this.needsWakeDraw = true;
    if (this.worker) {
      this.worker.postMessage({ type: 'flare', stem } satisfies WorkerInMessage);
    } else {
      this.painter?.flare(stem);
    }
  }

  private ensureSongSynced(state: EngineState): void {
    // By object, not id: a re-charted song keeps its id but has different notes.
    if (this.lastSong === state.song && this.songIndex) return;
    this.lastSong = state.song;
    const index = buildSongRenderIndex(state.song);
    this.songIndex = index;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';

    for (const stem of SPATIAL_STEM_ORDER) {
      this.lastStatusRefs[stem] = null;
      this.statusMirrors[stem] = new Uint8Array(index.stems[stem].count);
    }

    if (this.worker) {
      const msg: WorkerInMessage = {
        type: 'setSong',
        song: serializeSongForWorker(state.song),
      };
      this.worker.postMessage(msg);
    } else {
      this.painter?.setSongIndex(index);
    }
    this.refreshRoadSong();
    this.refreshFlow();
  }

  /**
   * A tap or miss sends the same reading again between frames. It keeps its
   * first timestamp, so old news is never taken for the current position.
   */
  private readingTime(songTime: number, running: boolean, now: number): number {
    const last = this.reading;
    if (running && last.running && songTime === last.songTime && now - last.at < 500) {
      return last.at;
    }
    this.reading = { songTime, at: now, running };
    return now;
  }

  private buildSnapshot(state: EngineState, clockRate = 0): RenderFrameSnapshot {
    const stem = state.activeStem;
    const runtime = state.stems[stem];
    let pressedMask = 0;
    const pressed = state.pressedLanes;
    for (let i = 0; i < pressed.length; i++) {
      if (pressed[i]) pressedMask |= 1 << i;
    }

    const now = performance.now();
    const readAt = this.readingTime(state.songTime, clockRate > 0, now);
    const snapshot: RenderFrameSnapshot = {
      phase: state.phase,
      activeStem: stem,
      scrollSpeed: state.scrollSpeed,
      songTime: state.songTime,
      ducked: runtime.ducked,
      pressedMask,
      clockRate,
      motion: this.motion,
      reactive: this.reactive,
      ageMs: now - readAt,
      sampledAt: readAt,
    };
    // Every snapshot built here is delivered, apart from a repeat of a frame
    // already sent, and a changed road never counts as a repeat.
    if (this.road !== this.sentRoad) snapshot.road = this.road;

    if (state.phase !== 'title' && this.songIndex) {
      // The mirror is what the painter has actually been sent. Always diff against
      // it when the status record changes (hit, miss, restart, highway switch):
      // skipping the diff leaves last run's flags behind and hides pending notes.
      if (this.lastStatusRefs[stem] !== runtime.noteStatus) {
        const prevNull = this.lastStatusRefs[stem] === null;
        this.lastStatusRefs[stem] = runtime.noteStatus;
        const stemIdx = this.songIndex.stems[stem];
        const mirror = this.statusMirrors[stem];
        const notes = state.song.stems[stem];
        const deltas: number[] = [];

        for (let i = 0; i < notes.length; i++) {
          const note = notes[i];
          const idx = stemIdx.idToIndex.get(note.id);
          if (idx === undefined) continue;
          const code = statusStringToCode(runtime.noteStatus[note.id]);
          if (mirror[idx] !== code) {
            mirror[idx] = code;
            if (!prevNull) {
              deltas.push(idx, code);
            }
          }
        }

        if (prevNull) {
          snapshot.fullStatus = mirror.slice();
        } else if (deltas.length > 0) {
          snapshot.statusDeltas = deltas;
        }
      }
    }

    return snapshot;
  }

  private post(snapshot: RenderFrameSnapshot): void {
    this.sentRoad = this.road;
    this.worker?.postMessage({ type: 'frame', snapshot } satisfies WorkerInMessage);
  }

  /**
   * Immediately forwards the latest state snapshot (note removals + pressed lanes)
   * on input events so hit bursts and note disappearance land on the exact same frame.
   */
  flushSnapshot(state: EngineState, clockRate = 1): void {
    this.ensureSongSynced(state);
    const snapshot = this.buildSnapshot(state, clockRate);
    this.needsWakeDraw = false;
    this.lastFrameSignature = '';
    if (this.worker) {
      this.post(snapshot);
      return;
    }
    this.sentRoad = this.road;
    this.painter?.applySnapshot(snapshot);
  }

  render(state: EngineState, dt: number, clockRate = 0): void {
    this.ensureSongSynced(state);
    const snapshot = this.buildSnapshot(state, clockRate);

    const isStaticPhase = state.phase === 'paused' || state.phase === 'ended';

    if (this.worker) {
      // Deduplicate identical paused/ended messages so the main thread stays idle while the worker animates/sleeps.
      const hasStatusChange = Boolean(snapshot.fullStatus || (snapshot.statusDeltas && snapshot.statusDeltas.length > 0));
      const sig = `${snapshot.phase}|${snapshot.activeStem}|${snapshot.scrollSpeed}|${snapshot.songTime.toFixed(4)}|${snapshot.ducked ? 1 : 0}|${snapshot.pressedMask}|${snapshot.motion ? 1 : 0}|${this.roadKey}`;
      if (isStaticPhase && !this.needsWakeDraw && !hasStatusChange && sig === this.lastFrameSignature) {
        return;
      }
      this.lastFrameSignature = sig;
      this.needsWakeDraw = false;
      this.post(snapshot);
      return;
    }

    if (!this.painter) return;
    const sig = `${snapshot.phase}|${snapshot.activeStem}|${snapshot.scrollSpeed}|${snapshot.songTime.toFixed(4)}|${snapshot.pressedMask}|${snapshot.motion ? 1 : 0}|${this.roadKey}`;
    if (
      isStaticPhase &&
      !this.needsWakeDraw &&
      !snapshot.fullStatus &&
      !snapshot.statusDeltas &&
      this.painter.isIdle(state.phase)
    ) {
      if (sig === this.lastFrameSignature) return;
      this.lastFrameSignature = sig;
    } else if (isStaticPhase) {
      this.lastFrameSignature = sig;
    } else {
      this.lastFrameSignature = '';
    }
    this.needsWakeDraw = false;
    this.sentRoad = this.road;
    this.painter.applySnapshot(snapshot);
    this.painter.render(dt, undefined, { at: performance.now() });
  }

  getGeometry(): HighwayGeometry {
    return this.geom;
  }

  isIdle(state: EngineState): boolean {
    if (state.phase === 'paused' && this.motion && !this.worker) return false;
    if (state.phase !== 'paused' && state.phase !== 'ended') return false;
    if (this.needsWakeDraw) return false;
    if (this.worker) return true;
    return this.painter ? this.painter.isIdle(state.phase) : true;
  }

  dispose(): void {
    this.endGlide?.();
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.onWindowResize);
      window.removeEventListener('scroll', this.onRectInvalidate);
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'dispose' } satisfies WorkerInMessage);
      } catch {
        // ignore if already closed
      }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.painter) {
      this.painter.dispose();
      this.painter = null;
    }
    this.canvas.remove();
  }
}
