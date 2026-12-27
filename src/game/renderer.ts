import { EngineState, LaneCount, NoteStatusDelta, SPATIAL_STEM_ORDER, StemId } from './types';
import {
  HighwayGeometry,
  computeGeometry,
  mapScreenToLane,
} from './rendering/geometry';
import { HighwayPainter } from './rendering/painter';
import {
  RenderFrameSnapshot,
  WorkerInMessage,
  statusStringToCode,
} from './rendering/protocol';
import {
  SongRenderIndex,
  buildSongRenderIndex,
  serializeSongForWorker,
} from './rendering/sceneBuilder';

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

/**
 * Decoupled highway renderer facade.
 * Automatically offloads Canvas2D rendering to a Dedicated Web Worker using OffscreenCanvas
 * when supported, with seamless fallback to the identical HighwayPainter on the main thread.
 * Tracks compact note-status deltas via object-reference checks (O(1) on steady frames).
 */
export class HighwayRenderer {
  private canvas: HTMLCanvasElement;
  private resizeObserver: ResizeObserver | null = null;
  private geom: HighwayGeometry;

  private worker: Worker | null = null;
  private painter: HighwayPainter | null = null;

  private songIndex: SongRenderIndex | null = null;
  private lastSongId = '';
  private lastStatusRefs: Record<StemId, Record<string, string> | null> = {
    drums: null,
    bass: null,
    guitar: null,
    piano: null,
    other: null,
  };
  private statusMirrors: Record<StemId, Uint8Array> = {
    drums: new Uint8Array(0),
    bass: new Uint8Array(0),
    guitar: new Uint8Array(0),
    piano: new Uint8Array(0),
    other: new Uint8Array(0),
  };
  private lastFrameSignature = '';
  private needsWakeDraw = true;
  private mode: 'worker' | 'main';
  private pendingDeltas: Record<StemId, number[]> = {
    drums: [],
    bass: [],
    guitar: [],
    piano: [],
    other: [],
  };
  private cachedRectLeft = 0;
  private cachedRectTop = 0;
  private rectDirty = true;
  private onRectInvalidate = () => {
    this.rectDirty = true;
  };

  constructor(host: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('data-testid', 'highway-canvas');
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    this.canvas.style.touchAction = 'none';
    host.appendChild(this.canvas);

    const w = host.clientWidth || window.innerWidth || 1;
    const h = host.clientHeight || window.innerHeight || 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.geom = computeGeometry(w, h, dpr);

    if (canUseOffscreenWorker()) {
      let worker: Worker | null = null;
      try {
        // Instantiate Worker BEFORE transferControlToOffscreen so a blocked module worker
        // leaves the HTMLCanvasElement untouched for the main-thread fallback context.
        worker = new Worker(
          new URL('./rendering/worker.ts', import.meta.url),
          { type: 'module' }
        );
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
      } catch {
        worker?.terminate();
        this.worker = null;
        this.mode = 'main';
      }
    } else {
      this.mode = 'main';
    }

    if (this.mode === 'main') {
      const ctx = this.canvas.getContext('2d', {
        alpha: false,
      }) as CanvasRenderingContext2D | null;
      if (!ctx) {
        throw new Error('2D canvas context unavailable');
      }
      this.painter = new HighwayPainter(ctx, w, h, dpr);
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onRectInvalidate, { passive: true });
      window.addEventListener('scroll', this.onRectInvalidate, { passive: true });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            this.resize(width, height);
          }
        }
      });
      this.resizeObserver.observe(host);
    }
  }

  getElement(): HTMLCanvasElement {
    return this.canvas;
  }

  getRenderMode(): 'worker' | 'main' {
    return this.mode;
  }

  private resize(w: number, h: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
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
  screenToLane(clientX: number, clientY: number, laneCount: number): number {
    if (this.rectDirty) {
      const rect = this.canvas.getBoundingClientRect();
      this.cachedRectLeft = rect.left;
      this.cachedRectTop = rect.top;
      this.rectDirty = false;
    }
    return mapScreenToLane(
      this.geom,
      clientX - this.cachedRectLeft,
      clientY - this.cachedRectTop,
      laneCount
    );
  }

  spawnHitBurst(lane: number, laneCount: number, isChord: boolean): void {
    this.needsWakeDraw = true;
    if (this.worker) {
      const msg: WorkerInMessage = { type: 'burst', lane, laneCount, isChord };
      this.worker.postMessage(msg);
    } else {
      this.painter?.spawnHitBurst(lane, laneCount, isChord);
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

  /**
   * Applies exact O(1) note-status deltas emitted by the engine so buildSnapshot
   * never has to scan the entire song on hit/miss frames.
   */
  applyNoteDeltas(
    stem: StemId,
    changedNotes: readonly NoteStatusDelta[],
    nextStatusRef: Record<string, string>
  ): void {
    if (!this.songIndex || changedNotes.length === 0) return;
    if (this.lastStatusRefs[stem] === null) {
      // Wait for initial fullStatus sync
      return;
    }
    const stemIdx = this.songIndex.stems[stem];
    const mirror = this.statusMirrors[stem];
    const queue = this.pendingDeltas[stem];
    for (let i = 0; i < changedNotes.length; i++) {
      const delta = changedNotes[i];
      const idx = stemIdx.idToIndex.get(delta.id);
      if (idx === undefined) continue;
      const code = statusStringToCode(delta.status);
      if (mirror[idx] !== code) {
        mirror[idx] = code;
        queue.push(idx, code);
      }
    }
    this.lastStatusRefs[stem] = nextStatusRef;
  }

  private ensureSongSynced(state: EngineState): void {
    if (this.lastSongId === state.song.id && this.songIndex) return;
    this.lastSongId = state.song.id;
    const index = buildSongRenderIndex(state.song);
    this.songIndex = index;
    this.needsWakeDraw = true;
    this.lastFrameSignature = '';

    for (const stem of SPATIAL_STEM_ORDER) {
      this.lastStatusRefs[stem] = null;
      this.statusMirrors[stem] = new Uint8Array(index.stems[stem].count);
      this.pendingDeltas[stem].length = 0;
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
  }

  private buildSnapshot(state: EngineState, clockRate = 0): RenderFrameSnapshot {
    const stem = state.activeStem;
    const runtime = state.stems[stem];
    let pressedMask = 0;
    const pressed = state.pressedLanes;
    for (let i = 0; i < pressed.length; i++) {
      if (pressed[i]) pressedMask |= 1 << i;
    }

    const snapshot: RenderFrameSnapshot = {
      phase: state.phase,
      activeStem: stem,
      laneCount: state.laneCount as LaneCount,
      scrollSpeed: state.scrollSpeed,
      songTime: state.songTime,
      ducked: runtime.ducked,
      pressedMask,
      clockRate,
    };

    if (state.phase !== 'title' && this.songIndex) {
      const queue = this.pendingDeltas[stem];
      if (queue.length > 0 && this.lastStatusRefs[stem] === runtime.noteStatus) {
        snapshot.statusDeltas = queue.splice(0, queue.length);
      } else if (this.lastStatusRefs[stem] !== runtime.noteStatus) {
        // Fallback full diff only on reset / restart / first sync / stem switch
        const prevNull = this.lastStatusRefs[stem] === null;
        this.lastStatusRefs[stem] = runtime.noteStatus;
        queue.length = 0;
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

  /**
   * Immediately forwards the latest state snapshot (note removals + pressed lanes)
   * on input events so hit bursts and note disappearance land on the exact same frame.
   */
  flushSnapshot(state: EngineState, clockRate = 1): void {
    this.ensureSongSynced(state);
    const snapshot = this.buildSnapshot(state, clockRate);
    this.needsWakeDraw = false;
    if (this.worker) {
      const msg: WorkerInMessage = { type: 'frame', snapshot };
      this.worker.postMessage(msg);
      return;
    }
    this.painter?.applySnapshot(snapshot);
  }

  render(state: EngineState, dt: number, clockRate = 0): void {
    this.ensureSongSynced(state);
    const snapshot = this.buildSnapshot(state, clockRate);

    const isStaticPhase = state.phase === 'paused' || state.phase === 'ended';

    if (this.worker) {
      // Deduplicate identical paused/ended messages so worker stays completely asleep at 0% CPU.
      const hasStatusChange = Boolean(snapshot.fullStatus || (snapshot.statusDeltas && snapshot.statusDeltas.length > 0));
      const sig = `${snapshot.phase}|${snapshot.activeStem}|${snapshot.laneCount}|${snapshot.scrollSpeed}|${snapshot.songTime.toFixed(4)}|${snapshot.ducked ? 1 : 0}|${snapshot.pressedMask}`;
      if (isStaticPhase && !this.needsWakeDraw && !hasStatusChange && sig === this.lastFrameSignature) {
        return;
      }
      this.lastFrameSignature = sig;
      this.needsWakeDraw = false;
      const msg: WorkerInMessage = { type: 'frame', snapshot };
      this.worker.postMessage(msg);
      return;
    }

    if (!this.painter) return;
    if (
      isStaticPhase &&
      !this.needsWakeDraw &&
      !snapshot.fullStatus &&
      !snapshot.statusDeltas &&
      this.painter.isIdle(state.phase)
    ) {
      const sig = `${snapshot.phase}|${snapshot.activeStem}|${snapshot.laneCount}|${snapshot.scrollSpeed}|${snapshot.songTime.toFixed(4)}|${snapshot.pressedMask}`;
      if (sig === this.lastFrameSignature) return;
      this.lastFrameSignature = sig;
    } else if (isStaticPhase) {
      this.lastFrameSignature = `${snapshot.phase}|${snapshot.activeStem}|${snapshot.laneCount}|${snapshot.scrollSpeed}|${snapshot.songTime.toFixed(4)}|${snapshot.pressedMask}`;
    } else {
      this.lastFrameSignature = '';
    }
    this.needsWakeDraw = false;
    this.painter.applySnapshot(snapshot);
    this.painter.render(dt);
  }

  getGeometry(): HighwayGeometry {
    return this.geom;
  }

  isIdle(state: EngineState): boolean {
    if (state.phase !== 'paused' && state.phase !== 'ended') return false;
    if (this.needsWakeDraw) return false;
    if (this.worker) return true;
    return this.painter ? this.painter.isIdle(state.phase) : true;
  }

  dispose(): void {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.onRectInvalidate);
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
