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
import { barOfLine } from './drumBars';
import { hasSecondOpinion } from './handRules';
import type { DrumHit, DrumKind } from './drums';
import { eventKind, isRide } from './drums';

/** A hit this much softer than the loud hits of that piece around it is a ghost note. */
const GHOST_RATIO = 0.45;
/** "Around it": this many beats before or after (two bars). */
const GHOST_WINDOW_BEATS = 8;
/**
 * A quiet passage is judged by its own level, but never against less than this
 * share of the song's loud hit, so a break made only of ghosts stays quiet.
 */
const GHOST_FLOOR = 0.5;
/** Share of the audible attacks in a bar the model must explain to be trusted. */
const MIN_COVERAGE = 0.4;
/**
 * Furthest an event may sit from the grid line it is charted on (s). Wide enough
 * for a swung eighth at slow tempos, which falls between two 16th lines.
 */
const MAX_SNAP_SEC = 0.07;

const GHOSTABLE: ReadonlySet<DrumKind> = new Set(['kick', 'snare', 'tom']);

/** A build-up is at least this many snare or tom strokes... */
const BUILD_MIN_STROKES = 6;
/** ...no further apart than this many beats (an 8th, with slack)... */
const BUILD_GAP_BEATS = 0.55;
/** ...whose softest stroke gets this much louder from its first third to its last. */
const BUILD_RISE = 1.4;

/**
 * Strokes of a crescendo roll. Its soft start is the build-up itself, not ghost
 * notes: a hand-made chart writes it from the first stroke. Ghost notes in a
 * groove stay level, so they never qualify.
 */
function buildUps(events: readonly SourceEvent[], period: number): Set<SourceEvent> {
  const strokes = events
    .filter((e) => {
      const kind = eventKind(e.class ?? -1);
      return (kind === 'snare' || kind === 'tom') && e.velocity !== undefined && Number.isFinite(e.onset);
    })
    .sort((a, b) => a.onset - b.onset);
  const out = new Set<SourceEvent>();
  // The softest stroke, not the average: accents move an average, only a real
  // crescendo lifts the floor.
  const softest = (list: readonly SourceEvent[]) => Math.min(...list.map((e) => e.velocity!));
  for (let from = 0, to = 1; to <= strokes.length; to++) {
    if (to < strokes.length && strokes[to].onset - strokes[to - 1].onset <= period * BUILD_GAP_BEATS) continue;
    const run = strokes.slice(from, to);
    const third = Math.floor(run.length / 3);
    if (run.length >= BUILD_MIN_STROKES && softest(run.slice(-third)) >= softest(run.slice(0, third)) * BUILD_RISE) {
      for (const e of run) out.add(e);
    }
    from = to;
  }
  return out;
}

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
 * The loud hit of each piece near a time. One loudness for the whole song would
 * read every backbeat of a soft verse as a ghost note and empty the verse. The
 * quieter of "just before" and "just after" is used, so the last bar ahead of a
 * loud chorus is still judged as part of its verse.
 */
function loudHitNear(events: readonly SourceEvent[], reachSec: number): (kind: DrumKind, t: number) => number {
  const byKind = new Map<DrumKind, Array<{ t: number; v: number }>>();
  for (const e of events) {
    const kind = eventKind(e.class ?? -1);
    if (!kind || e.velocity === undefined || !Number.isFinite(e.onset)) continue;
    const list = byKind.get(kind);
    if (list) list.push({ t: e.onset, v: e.velocity });
    else byKind.set(kind, [{ t: e.onset, v: e.velocity }]);
  }
  const song = new Map<DrumKind, number>();
  for (const [kind, list] of byKind) {
    list.sort((a, b) => a.t - b.t);
    song.set(kind, percentile(list.map((x) => x.v), 0.8));
  }
  return (kind, t) => {
    const list = byKind.get(kind);
    if (!list) return 0;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].t < t - reachSec) lo = mid + 1;
      else hi = mid;
    }
    const before: number[] = [];
    const after: number[] = [];
    for (let i = lo; i < list.length && list[i].t <= t + reachSec; i++) {
      if (list[i].t <= t) before.push(list[i].v);
      if (list[i].t >= t) after.push(list[i].v);
    }
    const overall = song.get(kind)!;
    // A side holding only the stroke itself says nothing about its surroundings.
    const sides = [before, after].filter((s) => s.length > 1).map((s) => percentile(s, 0.8));
    const local = sides.length ? Math.min(...sides) : overall;
    return Math.min(overall, Math.max(local, overall * GHOST_FLOOR));
  };
}

/**
 * Rewrites the kinds of every hit in a trusted bar. Each event goes to exactly
 * one grid line, so one drum stroke can never become two notes.
 *
 * `bars` is the grid line each bar starts on, or the beat (0..3) of the first
 * bar line. `audible` says whether the stem is really sounding at a time (bleed
 * guard).
 */
export function applyTranscription(
  hits: DrumHit[],
  events: readonly SourceEvent[],
  bars: number | readonly number[],
  period: number,
  audible: (t: number) => boolean,
): void {
  if (!events.length || !hits.length) return;
  const reach = Math.min(MAX_SNAP_SEC, period / 8 + 0.001);
  const loudHit = loudHitNear(events, period * GHOST_WINDOW_BEATS);
  const checked = hasSecondOpinion(events);
  const building = buildUps(events, period);
  /** Loudest event seen on each line: its onset stands for the stroke. */
  const leading = new Map<number, number>();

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
    if (checked && (e.agree ?? 0) >= 2) h.confirmed = true;
    // A kick or crash on an off-16th that one model heard and the audio shows no
    // attack for. Not toms or snare rolls: the models differ most there.
    else if (checked && e.agree === 1 && (kind === 'kick' || kind === 'crash') && i % 2 === 1 && !h.attack) continue;
    const loud = loudHit(kind, e.onset);
    const ghost =
      GHOSTABLE.has(kind) && e.velocity !== undefined && e.velocity < loud * GHOST_RATIO && !building.has(e);
    if (ghost) h.ghosts.add(kind);
    else {
      h.said.add(kind);
      // General MIDI numbers toms from the floor up: the smallest is the lowest.
      if (kind === 'tom') h.tom = Math.min(h.tom ?? e.class, e.class);
      if (kind === 'hat') {
        if (isRide(e.class)) h.ride = true;
        else h.hat = true;
      }
      h.strength = Math.max(h.strength, e.velocity === undefined ? 1 : Math.min(1, e.velocity / (loud || 1)));
      if ((e.velocity ?? 0) >= (leading.get(i) ?? 0)) {
        leading.set(i, e.velocity ?? 0);
        h.onset = e.onset;
      }
    }
  }

  const near = (i: number) => spoken.has(i) || spoken.has(i - 1) || spoken.has(i + 1);
  const barOf = (i: number) =>
    typeof bars === 'number' ? Math.floor((i - bars * 4) / 16) : barOfLine(bars, i);
  const coverage = new Map<number, { heard: number; covered: number; spoken: boolean }>();
  let heard = 0;
  let covered = 0;
  hits.forEach((h, i) => {
    const bar = coverage.get(barOf(i)) ?? { heard: 0, covered: 0, spoken: false };
    coverage.set(barOf(i), bar);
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
    const bar = coverage.get(barOf(i))!;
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
