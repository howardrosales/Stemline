/** Lights the receptor for as long as a sustain runs. The look lives in holdFx.ts. */
import { LANE_COUNT } from '../../types';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import type { HoldFx } from '../holdFx';
import type { RenderFrameSnapshot } from '../protocol';
import type { AnyCanvasCtx } from './canvas';
import type { LaneEffects } from './effects';

/** The sustains being held this frame, filled in while the ribbons are drawn. */
export class ActiveHolds {
  /** Bit per on-screen lane with a sustain running. */
  mask = 0;
  readonly start = new Float64Array(LANE_COUNT);
  readonly end = new Float64Array(LANE_COUNT);
  /** Road depth of each sustain's tail. */
  readonly tail = new Float32Array(LANE_COUNT);
}

export class SustainLights {
  private clock = 0;
  private sparkClock = 0;

  constructor(
    private holdFx: HoldFx,
    private effects: LaneEffects
  ) {}

  /** Also asks for the finger back when a sustain is waiting (after a pause). */
  draw(
    ctx: AnyCanvasCtx,
    g: HighwayGeometry,
    layout: LaneLayoutCache,
    holds: ActiveHolds,
    snap: RenderFrameSnapshot,
    songTime: number,
    dt: number
  ): void {
    if (holds.mask === 0) return;
    const motion = snap.motion !== false;
    const running = snap.phase === 'playing' && (snap.clockRate ?? 0) > 0;
    const waiting = snap.phase !== 'ended' && (snap.pressedMask & holds.mask) === 0;
    if (running) {
      this.clock += dt;
      this.sparkClock += dt;
    }
    const spark = motion && running && !waiting && this.sparkClock >= 0.045;
    if (spark) this.sparkClock = 0;
    const frame = { clock: this.clock, waiting, motion };

    for (let lane = 0; lane < LANE_COUNT; lane++) {
      if ((holds.mask & (1 << lane)) === 0) continue;
      const length = Math.max(0.001, holds.end[lane] - holds.start[lane]);
      const progress = Math.max(0, Math.min(1, (songTime - holds.start[lane]) / length));
      this.holdFx.draw(ctx, g, layout, { lane, progress, tailDepth: holds.tail[lane], part: snap.activeStem, pop: this.effects.receptorPop[lane] }, frame);
      if (waiting) continue;

      const glow = this.effects.laneGlow;
      if (running) glow[lane] = Math.max(glow[lane], 0.55);
      if (spark) this.effects.spray(g, layout, lane);
    }
  }
}
