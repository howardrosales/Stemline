/**
 * Rules for the "other" part: synths, strings, pads, winds and whatever else the
 * separator could not name. A hand charter plays it as one lead line:
 *
 *   - the transcription is cleaned first (duplicates, ghosts, octave overtones);
 *   - a transcriber that runs early or late by a constant amount is lined up;
 *   - quiet notes stay off the off-16ths, loud ones count as accents;
 *   - the pulse wins: where two notes are too close, the stronger beat stays;
 *   - 16ths are kept only when the song is slow enough for them;
 *   - a full chord stab on the bar line, or accented on a beat, is one hit
 *     for each thumb;
 *   - a sustain lasts as long as the note was played, not as long as the stem
 *     (which also holds reverb and separation bleed) keeps sounding.
 *
 * Lanes are the hand positions piano uses (`pianoLanes`).
 */
import { BASS_LIMITS } from './bass';
import { strokeAt } from './guitar';
import type { PatternBars, SourceEvent } from './common';
import type { Slot } from './pitched';

/** Onsets this close are one stroke of the transcription (s). */
const SAME_ONSET_SEC = 0.035;
/** A note this far over another struck with it is that note's overtone. */
const OVERTONES = [12, 19, 24];
/** Silence a chord stab needs on both sides to take both thumbs (s). */
const STAB_ROOM_SEC = 0.3;
/** Two reports of one pitch this close are one note that keeps sounding (s). */
const JOIN_SEC = 0.06;

/** A note under this share of the loudest one struck with it is bleed or a ghost. */
const GHOST_IN_STROKE = 0.4;
/** A constant offset under this is left alone: the notes already find their lines (s). */
const MIN_LAG_SEC = 0.03;
/** Offsets this close to the typical one agree with it (s). */
const LAG_SPREAD_SEC = 0.025;

/**
 * Merges the same pitch reported twice, drops notes far quieter than the rest of
 * their stroke (they would steer the lane from on top), then drops octaves and
 * twelfths struck together with a lower note. One note always survives at that
 * moment, so no note of the chart is lost.
 */
export function cleanOtherEvents(events: readonly SourceEvent[]): SourceEvent[] {
  const sorted = events
    .filter((e) => Number.isFinite(e.onset))
    .sort((a, b) => a.onset - b.onset || (a.pitch ?? 0) - (b.pitch ?? 0));

  const merged: SourceEvent[] = [];
  for (const e of sorted) {
    let same = -1;
    for (let k = merged.length - 1; k >= 0 && e.onset - merged[k].onset <= SAME_ONSET_SEC; k--) {
      if (e.pitch !== undefined && merged[k].pitch === e.pitch) same = k;
    }
    if (same < 0) {
      merged.push({ ...e });
      continue;
    }
    // The report that goes may be the louder or the longer one.
    const kept = merged[same];
    if (e.velocity !== undefined) kept.velocity = Math.max(kept.velocity ?? 0, e.velocity);
    if (e.offset !== undefined) kept.offset = Math.max(kept.offset ?? 0, e.offset);
  }

  /** The notes struck with `merged[i]`, itself included. */
  const stroke = (list: readonly SourceEvent[], i: number): SourceEvent[] => {
    let lo = i;
    let hi = i + 1;
    while (lo > 0 && list[i].onset - list[lo - 1].onset <= SAME_ONSET_SEC) lo--;
    while (hi < list.length && list[hi].onset - list[i].onset <= SAME_ONSET_SEC) hi++;
    return list.slice(lo, hi);
  };
  const clear = merged.filter(
    (e, i) =>
      e.velocity === undefined ||
      e.velocity >= GHOST_IN_STROKE * Math.max(...stroke(merged, i).map((x) => x.velocity ?? 0)),
  );
  return clear.filter((e, i) => {
    const p = e.pitch;
    return p === undefined || !stroke(clear, i).some((x) => OVERTONES.includes(p - (x.pitch ?? p)));
  });
}

/**
 * Soft attacks can put the whole transcription a little behind (or ahead of) the
 * beat grid, far enough that its notes miss their lines and the highway comes out
 * empty. When the notes near the 8th lines agree on one offset it is taken out.
 * Swing and syncopation do not agree, so they are left as written.
 */
export function alignOtherEvents(
  events: readonly SourceEvent[],
  lines: readonly number[],
  period: number,
): SourceEvent[] {
  const reach = Math.min(0.1, period * 0.2);
  const eighths = lines.filter((_, i) => i % 2 === 0);
  const offsets: number[] = [];
  let k = 0;
  for (const e of events) {
    while (k + 1 < eighths.length && Math.abs(eighths[k + 1] - e.onset) <= Math.abs(eighths[k] - e.onset)) k++;
    const d = e.onset - eighths[k];
    if (Math.abs(d) <= reach) offsets.push(d);
  }
  if (offsets.length < 8 || offsets.length < events.length * 0.4) return [...events];
  offsets.sort((a, b) => a - b);
  const lag = offsets[offsets.length >> 1];
  const agree = offsets.filter((d) => Math.abs(d - lag) <= LAG_SPREAD_SEC).length;
  if (Math.abs(lag) < MIN_LAG_SEC || agree < offsets.length * 0.6) return [...events];
  return events.map((e) => ({
    ...e,
    onset: e.onset - lag,
    ...(e.offset === undefined ? {} : { offset: e.offset - lag }),
  }));
}

/**
 * Closest two notes may come, in 16ths. Density follows seconds, not note
 * values: a 16th at 80 BPM is no faster than an 8th at 160.
 */
export function otherSlotGap(beatSec: number): number {
  return beatSec / 4 >= BASS_LIMITS.fastGap ? 1 : 2;
}

/** Where line `i` sits in its bar, 0-15. */
function inBar(i: number, phase: number, patterns?: PatternBars): number {
  let origin = phase * 4;
  for (const start of patterns?.starts ?? []) {
    if (start > i) break;
    origin = start;
  }
  return (((i - origin) % 16) + 16) % 16;
}

/**
 * Keeps notes at least `gap` lines apart, placing bar lines first, then beats,
 * then 8ths. (Taking them in time order would let a pickup remove the downbeat.)
 */
export function spaceByPulse(slots: Slot[], gap: number, phase: number, patterns?: PatternBars): void {
  if (gap <= 1) return;
  const weight = (i: number) => {
    const k = inBar(i, phase, patterns);
    return k === 0 ? 4 : k % 4 === 0 ? 3 : k % 2 === 0 ? 2 : 1;
  };
  const order = slots
    .flatMap((s, at) => (s.on ? [{ at, w: weight(s.i) }] : []))
    .sort((a, b) => b.w - a.w || a.at - b.at);
  const kept = new Set<number>();
  for (const { at } of order) {
    let free = true;
    for (let k = at - gap + 1; k < at + gap; k++) free &&= !kept.has(k);
    if (free) kept.add(at);
    else slots[at].on = false;
  }
}

/**
 * Three or more different notes with room around them, struck on a bar line or
 * accented on a beat.
 */
export function markStabs(
  hits: Slot[],
  events: readonly SourceEvent[],
  phase: number,
  patterns?: PatternBars,
): void {
  hits.forEach((h, k) => {
    const at = inBar(h.i, phase, patterns);
    if (at !== 0 && !(at % 4 === 0 && h.accent)) return;
    if (k && h.t - hits[k - 1].t < STAB_ROOM_SEC) return;
    if (k + 1 < hits.length && hits[k + 1].t - h.t < STAB_ROOM_SEC) return;
    const classes = new Set(
      strokeAt(events, h.t).flatMap((e) => (e.pitch === undefined ? [] : [e.pitch % 12]))
    );
    h.chord = classes.size >= 3;
  });
}

/** A written note shorter than this is a stab: a tap, however long the reverb rings (beats). */
export const MIN_WRITTEN_HOLD_BEATS = 0.75;

/**
 * How long the transcription hears the note at `t` sounding (s), joining a long
 * note it reported in pieces. Null when it gives no end.
 */
export function playedLength(events: readonly SourceEvent[], t: number): number | null {
  let end: number | null = null;
  for (const e of events) {
    if (e.offset === undefined || Math.abs(e.onset - t) > 0.07) continue;
    let until = e.offset;
    for (const next of events) {
      if (next.pitch === e.pitch && next.offset !== undefined && next.onset > e.onset && next.onset <= until + JOIN_SEC) {
        until = Math.max(until, next.offset);
      }
    }
    end = Math.max(end ?? until, until);
  }
  return end === null ? null : end - t;
}
