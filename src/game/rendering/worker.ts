import { HighwayPainter } from './painter';
import { WorkerInMessage, WorkerOutMessage } from './protocol';
import { buildSongRenderIndex } from './sceneBuilder';

interface WorkerScopeLike {
  onmessage: ((ev: MessageEvent<WorkerInMessage>) => void) | null;
  requestAnimationFrame?: (cb: (ts: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  postMessage: (msg: WorkerOutMessage) => void;
}

const scope = globalThis as unknown as WorkerScopeLike;

let painter: HighwayPainter | null = null;
let rafId = 0;
let running = false;
let lastTime = 0;
let disposed = false;

function stopLoop(): void {
  if (!running) return;
  running = false;
  if (rafId && scope.cancelAnimationFrame) {
    scope.cancelAnimationFrame(rafId);
  }
  rafId = 0;
}

function tick(now: number): void {
  if (disposed || !painter) {
    stopLoop();
    return;
  }
  const elapsed = lastTime > 0 ? Math.max(0.001, (now - lastTime) / 1000) : 1 / 60;
  lastTime = now;

  // Effects take small steps; the song clock needs the time that really passed.
  painter.render(Math.min(0.033, elapsed), undefined, {
    at: now,
    elapsed: Math.min(0.25, elapsed),
  });

  if (painter.isIdle()) {
    // Sleep worker rAF completely when paused & all particles/glows have settled (0% battery drain)
    stopLoop();
    return;
  }

  if (scope.requestAnimationFrame) {
    rafId = scope.requestAnimationFrame(tick);
  }
}

function ensureLoop(): void {
  if (disposed || running || !painter) return;
  running = true;
  lastTime = 0;
  if (scope.requestAnimationFrame) {
    rafId = scope.requestAnimationFrame(tick);
  } else {
    // Fallback single immediate frame if worker rAF is unavailable
    painter.render(1 / 60);
    running = false;
  }
}

function paintImmediate(): void {
  if (!painter) return;
  if (running) return;
  painter.render(1 / 60);
}

scope.onmessage = (ev: MessageEvent<WorkerInMessage>) => {
  const msg = ev.data;
  switch (msg.type) {
    case 'init': {
      const ctx = msg.canvas.getContext('2d', {
        alpha: false,
      }) as OffscreenCanvasRenderingContext2D | null;
      if (!ctx) {
        scope.postMessage({ type: 'failed' });
        return;
      }
      msg.canvas.addEventListener('contextrestored', () => {
        painter?.invalidate();
        paintImmediate();
        ensureLoop();
      });
      painter = new HighwayPainter(
        ctx,
        msg.width,
        msg.height,
        msg.dpr,
        (w, h) => new OffscreenCanvas(Math.max(1, w), Math.max(1, h))
      );
      ensureLoop();
      scope.postMessage({ type: 'ready' });
      break;
    }
    case 'resize': {
      if (!painter) return;
      painter.resize(msg.width, msg.height, msg.dpr);
      // Resizing blanks the canvas: repaint now rather than showing a black frame.
      painter.render(0);
      if (!painter.isIdle()) ensureLoop();
      break;
    }
    case 'flow': {
      painter?.setFlow(msg.flow);
      if (painter && painter.isIdle()) paintImmediate();
      break;
    }
    case 'setSong': {
      if (!painter) return;
      painter.setSongIndex(buildSongRenderIndex(msg.song));
      if (painter.isIdle()) paintImmediate();
      else ensureLoop();
      break;
    }
    case 'frame': {
      if (!painter) return;
      msg.snapshot.sampledAt = performance.now() - (msg.snapshot.ageMs ?? 0);
      painter.applySnapshot(msg.snapshot);
      if (
        (msg.snapshot.phase === 'paused' || msg.snapshot.phase === 'ended') &&
        painter.isIdle(msg.snapshot.phase)
      ) {
        stopLoop();
        paintImmediate();
      } else {
        ensureLoop();
      }
      break;
    }
    case 'burst': {
      if (!painter) return;
      painter.spawnHitBurst(msg.lane);
      ensureLoop();
      break;
    }
    case 'timing': {
      if (!painter) return;
      painter.showTimingFeedback(msg.deltaSec, msg.isMiss);
      ensureLoop();
      break;
    }
    case 'stemMotion':
      painter?.setStemMotion(msg.motion);
      if (painter?.isIdle()) paintImmediate();
      break;
    case 'roadSong':
      painter?.setRoadSong(msg.song);
      ensureLoop();
      break;
    case 'impact':
      painter?.roadImpact(msg.impact);
      ensureLoop();
      break;
    case 'flare': {
      if (!painter) return;
      painter.flare(msg.stem);
      ensureLoop();
      break;
    }
    case 'dispose': {
      disposed = true;
      stopLoop();
      painter?.dispose();
      painter = null;
      break;
    }
  }
};
