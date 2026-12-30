/** Sustains for pitched stems: sizing them on the grid and keeping them apart. */
import type { ChartConfig } from './config';
import { findNearestSpot } from './grid';
import { comparePriorityDesc } from './priority';
import type { CandidateNote, SnapSpot } from './types';

export interface Sustain {
  type: CandidateNote['type'];
  length: number;
}

const TAP: Readonly<Sustain> = { type: 'tap', length: 0 };

/**
 * Snaps a pitched hold's release (offset) onto the beat grid, bounded by
 * `[spotTime + holdMinMs, min(spotTime + holdMaxSec, duration - 0.05)]`.
 */
export function snapHoldLengthToGrid(
  spots: readonly SnapSpot[],
  onsetSpotTime: number,
  rawOnset: number,
  rawOffset: number,
  duration: number,
  config: ChartConfig,
): Sustain {
  const rawDur = Math.max(0, rawOffset - rawOnset);
  const minHoldSec = config.holdMinMs / 1000;
  if (rawDur < minHoldSec) return { ...TAP };

  const maxEnd = Math.min(onsetSpotTime + config.holdMaxSec, duration - 0.05);
  const minEnd = onsetSpotTime + minHoldSec;
  if (maxEnd < minEnd) return { ...TAP };

  const targetEnd = Math.min(onsetSpotTime + rawDur, maxEnd);
  let snappedEnd = findNearestSpot(spots, targetEnd, 0.015).spot.time;
  const inRange = (s: SnapSpot) => s.time >= minEnd - 1e-4 && s.time <= maxEnd + 1e-4;

  if (snappedEnd > maxEnd + 1e-4) {
    // Step back to the latest valid grid spot within holdMaxSec and the song end.
    snappedEnd = [...spots].reverse().find(inRange)?.time ?? maxEnd;
  } else if (snappedEnd < minEnd - 1e-4) {
    // Step forward to the earliest valid spot if nearest landed just under the minimum.
    snappedEnd = spots.find(inRange)?.time ?? targetEnd;
  }

  const length = Math.min(config.holdMaxSec, Math.max(0, snappedEnd - onsetSpotTime));
  if (length + 1e-4 < minHoldSec) return { ...TAP };
  return { type: 'hold', length: Number(length.toFixed(4)) };
}

/**
 * Shortens a hold so it ends on the latest grid spot no later than `maxEnd`.
 * Returns the new length, or null if it could no longer be at least `minHoldSec`.
 */
export function trimHoldTail(
  spots: readonly SnapSpot[],
  startTime: number,
  maxEnd: number,
  minHoldSec: number,
): number | null {
  const minEnd = startTime + minHoldSec;
  if (maxEnd + 1e-4 < minEnd) return null;

  let end = maxEnd; // Used as is when no grid spot fits.
  for (let i = spots.length - 1; i >= 0; i--) {
    const t = spots[i].time;
    if (t <= maxEnd + 1e-4 && t >= minEnd - 1e-4) {
      end = t;
      break;
    }
  }
  const length = Number((end - startTime).toFixed(4));
  return length >= minHoldSec - 1e-4 ? length : null;
}

function demoteToTap(note: CandidateNote): void {
  note.type = 'tap';
  note.length = 0;
}

/**
 * At most one hold per spot: the strongest stays a hold and the other chord
 * notes become taps, to avoid confusing multi-hold clutter. Mutates.
 */
export function keepOneHoldPerSpot(candidates: readonly CandidateNote[]): void {
  const bySpot = new Map<number, CandidateNote[]>();
  for (const c of candidates) {
    if (c.type !== 'hold') continue;
    const holds = bySpot.get(c.spotTime);
    if (holds) holds.push(c);
    else bySpot.set(c.spotTime, [c]);
  }
  for (const holds of bySpot.values()) {
    const best = holds.reduce((a, b) => (comparePriorityDesc(b, a) < 0 ? b : a));
    for (const h of holds) if (h !== best) demoteToTap(h);
  }
}

/**
 * No two holds overlap on the highway. When a later hold begins, the earlier
 * tail is trimmed to end `collisionGapMs` before it. If they are too close for
 * both to be holds, the stronger stays one and the other becomes a tap. Mutates.
 */
export function trimSequentialHolds(
  candidates: readonly CandidateNote[],
  spots: readonly SnapSpot[],
  config: ChartConfig,
): void {
  const gapSec = config.collisionGapMs / 1000;
  const minHoldSec = config.holdMinMs / 1000;
  const holds = candidates
    .filter((c) => c.type === 'hold' && c.length > 0)
    .sort((a, b) => a.spotTime - b.spotTime);

  for (let i = 0; i < holds.length; i++) {
    const cur = holds[i];
    if (cur.type !== 'hold' || cur.length <= 0) continue;

    for (let j = i + 1; j < holds.length; j++) {
      const next = holds[j];
      if (next.type !== 'hold' || next.length <= 0) continue;
      if (next.spotTime >= cur.spotTime + cur.length + gapSec - 1e-4) break;

      const trimmed = trimHoldTail(spots, cur.spotTime, next.spotTime - gapSec, minHoldSec);
      if (trimmed !== null) {
        cur.length = trimmed;
        break;
      }
      if (comparePriorityDesc(next, cur) < 0) {
        demoteToTap(cur);
        break;
      }
      // `next` lost; keep checking later holds against `cur`.
      demoteToTap(next);
    }
  }
}
