/**
 * What the player has actually played, read from the note statuses. The stage
 * effects of the played part come from here, so a note that is only allowed to
 * go by moves nothing, however loud it is in the recording.
 */
import { HIT_WINDOW_EARLY, HIT_WINDOW_LATE } from '../../types';
import type { StemMotionTrack } from '../../../model/stemMotion';
import { NOTE_HIT, NOTE_HOLDING, NOTE_PENDING } from '../protocol';
import type { StemRenderIndex } from '../sceneBuilder';

/** Notes hit in a row for the effects to be at full strength. */
export const FULL_STREAK = 16;
/** Share of full strength the very first hit already earns. */
const FIRST_HIT = 0.6;
/** A pending note this recent may still be hit (input offset included). */
const STILL_OPEN_SEC = HIT_WINDOW_LATE + 0.25;
/** No effect of a hit outlives this. */
const LOOKBACK_SEC = 2;
/** Most hits kept for one frame. */
const CAPACITY = 48;

/** Index of the last entry at or before `t`, or -1. */
export function lastAtOrBefore(times: ArrayLike<number>, t: number, length = times.length): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

const struck = (status: number) => status === NOTE_HIT || status === NOTE_HOLDING;

/** Notes hit in a row up to now; 0 after a miss and before the first hit. */
export function streakAt(notes: StemRenderIndex, status: Uint8Array, t: number): number {
  let streak = 0;
  for (
    let i = lastAtOrBefore(notes.spotTimes, t + HIT_WINDOW_EARLY + 0.05);
    i >= 0 && streak < FULL_STREAK;
    i--
  ) {
    if (struck(status[i])) streak++;
    else if (status[i] !== NOTE_PENDING || notes.spotTimes[i] < t - STILL_OPEN_SEC) break;
  }
  return streak;
}

/** 0 until something is hit, then builds with the streak up to 1. */
export function engagementFor(streak: number): number {
  if (streak <= 0) return 0;
  return FIRST_HIT + (1 - FIRST_HIT) * Math.min(1, (streak - 1) / (FULL_STREAK - 1));
}

/** Lanes (bit per lane) whose sustain is being held right now. */
export function heldLanes(notes: StemRenderIndex, status: Uint8Array, t: number): number {
  let mask = 0;
  for (let h = lastAtOrBefore(notes.holdSpotTimes, t + 0.15, notes.holdCount); h >= 0; h--) {
    // Nothing earlier can still be sounding.
    if (notes.holdMaxTailPrefix[h] < t - 0.2) break;
    const i = notes.holdNoteIndices[h];
    if (status[i] === NOTE_HOLDING) mask |= 1 << (notes.rawLanes[i] % 4);
  }
  return mask;
}

/** The recent hits, oldest first. Chords are one hit. Reused every frame. */
export class PlayedHits {
  readonly times = new Float64Array(CAPACITY);
  readonly power = new Float32Array(CAPACITY);
  readonly lanes = new Uint8Array(CAPACITY);
  count = 0;
  /** When each struck note was first seen, so the effect starts with the tap. */
  private starts = new Map<number, number>();

  clear(): void {
    this.starts.clear();
    this.count = 0;
  }

  read(notes: StemRenderIndex, status: Uint8Array, t: number, track: StemMotionTrack | null): void {
    let at = CAPACITY;
    let spot = Number.NaN;
    let size = 0;
    for (let i = lastAtOrBefore(notes.spotTimes, t + 0.15); i >= 0; i--) {
      const time = notes.spotTimes[i];
      if (time < t - LOOKBACK_SEC) break;
      if (!struck(status[i])) {
        this.starts.delete(i);
        continue;
      }
      let start = this.starts.get(i);
      if (start === undefined || start > t) {
        start = Math.abs(t - time) <= 0.15 ? t : time;
        this.starts.set(i, start);
      }
      const lane = 1 << (notes.rawLanes[i] % 4);
      if (time === spot) {
        size++;
        this.lanes[at] |= lane;
        this.times[at] = Math.min(this.times[at], start);
        this.power[at] = Math.min(1, this.power[at] + 0.15);
        continue;
      }
      if (at === 0) break;
      at--;
      spot = time;
      size = 1;
      this.times[at] = start;
      this.lanes[at] = lane;
      this.power[at] = loudnessOfHit(track, time, size);
    }
    this.count = CAPACITY - at;
    this.times.copyWithin(0, at);
    this.power.copyWithin(0, at);
    this.lanes.copyWithin(0, at);
    // Two quick taps can land out of order; searches need ascending times.
    for (let i = 1; i < this.count; i++) {
      if (this.times[i] < this.times[i - 1]) this.times[i] = this.times[i - 1];
    }
  }
}

/** How hard the recording hits where this note is, never too faint to be felt. */
function loudnessOfHit(track: StemMotionTrack | null, time: number, size: number): number {
  let heard = 0.6;
  if (track) {
    const i = lastAtOrBefore(track.times, time + 0.07);
    if (i >= 0 && Math.abs(track.times[i] - time) <= 0.07) heard = track.power[i];
  }
  return Math.min(1, Math.max(0.48, heard) + 0.15 * (size - 1));
}
