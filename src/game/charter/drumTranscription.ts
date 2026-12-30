/**
 * Puts the drum transcription (adt-str) onto the 16th grid.
 *
 * The model hears individual pieces far better than three frequency bands can,
 * including double kicks, tom runs and pickups that never stand out as a new
 * attack in the mix. So where it is present and agrees with the audio, it says
 * WHAT was hit; the audio still has to be audibly playing there, and still
 * decides the exact time later (`timing.ts`). Bars it clearly missed keep the
 * audio-only reading.
 */
import { SourceEvent, percentile } from './common';
import type { DrumHit, DrumKind } from './drums';
import { eventKind } from './drums';

/** A hit this much softer than the piece's usual loud hit is a ghost note. */
const GHOST_RATIO = 0.45;
/** Share of the audible attacks in a bar the model must explain to be trusted. */
const MIN_COVERAGE = 0.4;
/** Furthest an event may sit from the grid line it is charted on (s). */
const MAX_SNAP_SEC = 0.055;

const GHOSTABLE: ReadonlySet<DrumKind> = new Set(['kick', 'snare', 'tom']);

/** Index of the line nearest to `t` (lines are sorted). */
function nearestLine(hits: readonly DrumHit[], t: number): number {
  let lo = 0;
  let hi = hits.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (hits[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo === hits.length) return lo - 1;
  return lo > 0 && t - hits[lo - 1].t <= hits[lo].t - t ? lo - 1 : lo;
}

/**
 * Rewrites the kinds of every hit in a trusted bar. Each event goes to exactly
 * one grid line, so one drum stroke can never become two notes.
 *
 * `audible` says whether the stem is really sounding at a time (bleed guard).
 */
export function applyTranscription(
  hits: DrumHit[],
  events: readonly SourceEvent[],
  phase: number,
  period: number,
  audible: (t: number) => boolean,
): void {
  if (!events.length || !hits.length) return;
  const reach = Math.min(MAX_SNAP_SEC, period / 8 + 0.001);

  // What a normal loud hit of each piece measures in this song.
  const velocities = new Map<DrumKind, number[]>();
  for (const e of events) {
    const kind = eventKind(e.class ?? -1);
    if (!kind || e.velocity === undefined) continue;
    const list = velocities.get(kind);
    if (list) list.push(e.velocity);
    else velocities.set(kind, [e.velocity]);
  }
  const loudHit = new Map([...velocities].map(([kind, list]) => [kind, percentile(list, 0.8)]));

  /** Lines the model says anything about, percussion with no lane included. */
  const spoken = new Set<number>();
  for (const e of events) {
    if (!Number.isFinite(e.onset) || e.class === undefined) continue;
    const i = nearestLine(hits, e.onset);
    const h = hits[i];
    if (Math.abs(h.t - e.onset) > reach || h.t < 0 || !audible(e.onset)) continue;
    spoken.add(i);
    const kind = eventKind(e.class);
    if (!kind) continue;
    const ghost = GHOSTABLE.has(kind) && e.velocity !== undefined && e.velocity < (loudHit.get(kind) ?? 0) * GHOST_RATIO;
    if (ghost) h.ghosts.add(kind);
    else {
      h.said.add(kind);
      h.strength = Math.max(h.strength, e.velocity === undefined ? 1 : Math.min(1, e.velocity / (loudHit.get(kind) || 1)));
    }
  }

  const near = (i: number) => spoken.has(i) || spoken.has(i - 1) || spoken.has(i + 1);
  const barOf = (i: number) => Math.floor((i - phase * 4) / 16);
  const bars = new Map<number, { heard: number; covered: number; spoken: boolean }>();
  let heard = 0;
  let covered = 0;
  hits.forEach((h, i) => {
    const bar = bars.get(barOf(i)) ?? { heard: 0, covered: 0, spoken: false };
    bars.set(barOf(i), bar);
    if (spoken.has(i)) bar.spoken = true;
    if (!h.on) return;
    bar.heard++;
    heard++;
    if (near(i)) {
      bar.covered++;
      covered++;
    }
  });
  // A transcription that explains little of the whole song does not fit this audio.
  const usable = covered >= heard * MIN_COVERAGE;

  hits.forEach((h, i) => {
    const bar = bars.get(barOf(i))!;
    if (!usable || !bar.spoken || bar.covered < bar.heard * MIN_COVERAGE) {
      // Audio reading, with whatever the model did hear added on top.
      if (h.on) h.said.forEach((kind) => h.kinds.add(kind));
      if (h.kinds.has('tom')) h.kinds.delete('snare');
      return;
    }
    h.trusted = true;
    if (spoken.has(i)) {
      h.kinds = new Set(h.said);
    } else if (near(i) || i % 4 !== 0) {
      // The neighbouring line already carries this attack, or it is a stray off the beat.
      h.kinds.clear();
    } else {
      // A clear kick or snare on the beat that the model skipped.
      h.kinds = new Set([...h.kinds].filter((k) => k === 'kick' || k === 'snare'));
    }
    h.on = h.kinds.size > 0;
  });
}
