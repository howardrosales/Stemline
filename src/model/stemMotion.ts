/**
 * What the stage needs to move with a part: how loud it is over time and when it
 * hits. Small enough to hand to the render worker in one message.
 */
import type { StemId } from './song';

/** Loudness readings per second in `StemMotionTrack.level`. */
export const MOTION_LEVEL_HZ = 50;

export interface StemMotionTrack {
  /** 0..255 loudness, already shaped to the part's feel (bass swells, drums snap). */
  level: Uint8Array;
  /** Song time of each hit, ascending. */
  times: Float32Array;
  /** 0..1 strength of each hit. */
  power: Float32Array;
}

/** Parts still being listened to are simply absent. */
export type StemMotionSet = Partial<Record<StemId, StemMotionTrack>>;
