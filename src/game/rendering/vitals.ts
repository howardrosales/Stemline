/**
 * How the current run is going, boiled down to a few 0..1 signals that the
 * highway edges listen to. A read-only listener on engine feedback events, like
 * the scorer: it never changes what counts as a hit.
 */
import { EngineFeedbackEvent, SPATIAL_STEM_ORDER, StemId } from '../types';
import type { Driver } from './highwayDna';

export interface Vitals extends Record<Driver, number> {
  /** -1 (rushing) .. 1 (dragging). */
  lean: number;
  /** Recent misses; heals within seconds. */
  scar: number;
  /** Bit i set = SPATIAL_STEM_ORDER[i] is locked. */
  locked: number;
}

export const IDLE_VITALS: Vitals = {
  flow: 0,
  finesse: 0,
  hold: 0,
  chord: 0,
  ensemble: 0,
  depth: 0,
  lean: 0,
  scar: 0,
  locked: 0,
};

/** The slice of RunScorer this needs. */
export interface RunState {
  streak: number;
  available: readonly StemId[];
  isLocked(stem: StemId, time: number): boolean;
}

const KEYS = Object.keys(IDLE_VITALS) as (keyof Vitals)[];

/** Coarse steps keep worker messages from changing on every frame. */
function step(v: number): number {
  return Math.round(v * 40) / 40;
}

export class VitalsTracker {
  private hits = 0;
  private quality = 0;
  private lean = 0;
  private chord = 0;
  private hold = 0;
  private scar = 0;
  private time = 0;
  private last: Vitals = IDLE_VITALS;

  reset(): void {
    this.hits = 0;
    this.quality = 0;
    this.lean = 0;
    this.chord = 0;
    this.hold = 0;
    this.scar = 0;
    this.time = 0;
    this.last = IDLE_VITALS;
  }

  private decayTo(time: number): void {
    const dt = time - this.time;
    if (dt <= 0) return;
    this.time = time;
    this.scar *= Math.pow(0.5, dt / 4);
    this.hold *= Math.pow(0.5, dt / 25);
  }

  apply(events: readonly EngineFeedbackEvent[]): void {
    for (const ev of events) {
      this.decayTo(ev.songTime);
      if (ev.type === 'hit' || ev.type === 'hold_start') {
        const delta = ev.timingDelta ?? 0;
        const abs = Math.abs(delta);
        const grade = abs <= 0.035 ? 1 : abs <= 0.065 ? 0.7 : 0.25;
        this.hits += 1;
        this.quality += (grade - this.quality) * 0.07;
        this.lean += (Math.max(-1, Math.min(1, delta / 0.08)) - this.lean) * 0.1;
        this.chord += ((ev.chord ? 1 : 0) - this.chord) * 0.08;
      } else if (ev.type === 'hold_complete') {
        this.hold = Math.min(1, this.hold + 0.28);
      } else if ((ev.type === 'miss' && !ev.stale) || ev.type === 'hold_fail') {
        this.scar = Math.min(1, this.scar + 0.45);
        this.quality *= 0.85;
      } else if (ev.type === 'empty_tap' && ev.overstrum) {
        this.scar = Math.min(1, this.scar + 0.25);
      }
    }
  }

  /** Current signals. Returns the same object until something visibly changes. */
  read(run: RunState, time: number): Vitals {
    this.decayTo(time);
    let locked = 0;
    let count = 0;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (run.isLocked(SPATIAL_STEM_ORDER[i], time)) {
        locked |= 1 << i;
        count += 1;
      }
    }
    const next: Vitals = {
      flow: step(1 - Math.exp(-run.streak / 28)),
      finesse: step(Math.min(1, this.quality * 1.1)),
      hold: step(this.hold),
      chord: step(Math.min(1, this.chord * 2)),
      ensemble: step(count / Math.max(1, run.available.length)),
      depth: step(1 - Math.exp(-this.hits / 140)),
      lean: step(this.lean),
      scar: step(this.scar),
      locked,
    };
    if (KEYS.every((k) => next[k] === this.last[k])) return this.last;
    this.last = next;
    return next;
  }
}
