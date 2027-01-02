/**
 * Where a struck note goes. Instead of blinking out, its gem is drawn into the
 * pad it was played on: it slides the last few pixels to the strike position,
 * flattens and fades, over the pad's own hit flash (effects.ts).
 *
 * This is only the bookkeeping. The gem itself is drawn by notePucks.ts, so it
 * leaves looking exactly as it arrived. Picture only: judging and scoring never
 * see it. Pooled; nothing allocates per hit.
 */
import { NOTE_HIT, NOTE_HOLDING, NOTE_PENDING } from '../protocol';

/** About nine frames at 60Hz: long enough to see, over before the next note. */
export const ABSORB_SEC = 0.15;
/** More than four lanes can be struck within one `ABSORB_SEC`. */
const SLOTS = 16;

export interface Absorbing {
  active: boolean;
  noteIdx: number;
  age: number;
  /**
   * How far from the line the gem was when struck, as a share of the lookahead
   * (negative once past it). NaN until it is first drawn.
   */
  from: number;
}

/** A note has just been struck, as opposed to a sustain finishing or a reset. */
export function isFreshStrike(prev: number, next: number): boolean {
  return prev === NOTE_PENDING && (next === NOTE_HIT || next === NOTE_HOLDING);
}

/** The gem's shape `p` (0..1) of the way in: where it has got to and how much is left. */
export function absorbShape(p: number, motion: boolean) {
  const t = Math.max(0, Math.min(1, p));
  const eased = 1 - (1 - t) * (1 - t);
  return {
    travel: motion ? eased : 0,
    scaleX: motion ? 1 - 0.14 * eased : 1,
    scaleY: motion ? 1 - 0.75 * eased : 1,
    alpha: 1 - t * t,
  };
}

export class AbsorbPool {
  readonly slots: Absorbing[] = Array.from({ length: SLOTS }, () => ({
    active: false,
    noteIdx: 0,
    age: 0,
    from: Number.NaN,
  }));
  private cursor = 0;

  get busy(): boolean {
    return this.slots.some((s) => s.active);
  }

  /** Takes in a struck note, reusing the oldest slot when all are in use. */
  add(noteIdx: number): void {
    const slot = this.slots[this.cursor];
    this.cursor = (this.cursor + 1) % SLOTS;
    slot.active = true;
    slot.noteIdx = noteIdx;
    slot.age = 0;
    slot.from = Number.NaN;
  }

  advance(dt: number): void {
    for (const slot of this.slots) {
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= ABSORB_SEC) slot.active = false;
    }
  }

  clear(): void {
    for (const slot of this.slots) slot.active = false;
  }
}
