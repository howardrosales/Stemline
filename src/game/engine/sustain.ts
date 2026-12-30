/** Timing rules for a sustain that is being held. */
import { ActiveHold, HOLD_TAIL_GRACE } from '../types';

/** Lift-off forgiveness, never more than a short sustain can spare. */
export function tailGraceSec(lengthSec: number): number {
  return Math.min(HOLD_TAIL_GRACE, lengthSec * 0.4);
}

/** Seconds of the tail that have crossed the line while being held. */
export function sustainHeldSec(hold: ActiveHold, judgeTime: number): number {
  if (hold.lifted) return hold.liftedSec ?? 0;
  return Math.max(0, Math.min(hold.lengthSec, judgeTime - (hold.endTime - hold.lengthSec)));
}

/** Far enough along that letting go still counts as the whole sustain. */
export function isCarried(hold: ActiveHold, judgeTime: number): boolean {
  return judgeTime >= hold.endTime - tailGraceSec(hold.lengthSec);
}
