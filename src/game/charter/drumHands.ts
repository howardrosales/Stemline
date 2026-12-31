/**
 * The habits of a human drum charter writing for two thumbs: which pad a piece
 * goes on, and which hits are worth both thumbs. Pure functions, no audio.
 *
 * On screen the highway has two halves. Kick and snare live on the left, hi-hat,
 * toms and crash on the right (`drumThumbs`), so:
 *
 *   - a two-pad hit is always one piece from each half;
 *   - toms step across lanes, so a fill can be seen moving down the kit;
 *   - a fill is played one note at a time;
 *   - a crash that is keeping time is charted like a time-keeper, not an accent.
 *
 * No rule adds a hit that was not played.
 */
import type { SourceEvent } from './common';
import { DRUM_LIMITS } from './drumPlayability';
import { CHORD_STREAM_SEC } from './handRules';
import type { DrumKind } from './drums';

/* ---------------------------------- pads ----------------------------------- */

export type DrumPads = Record<DrumKind, number>;

/**
 * The lanes of one strike: at most one per thumb. Snare beats kick on the left
 * (it is the backbeat); crash beats tom beats hi-hat on the right. A high tom
 * takes the pad left of the other toms (the hi-hat's).
 */
export function padsFor(kinds: ReadonlySet<DrumKind>, pads: DrumPads, highTom: boolean): number[] {
  const out: number[] = [];
  if (kinds.has('snare')) out.push(pads.snare);
  else if (kinds.has('kick')) out.push(pads.kick);
  if (kinds.has('crash')) out.push(pads.crash);
  else if (kinds.has('tom')) out.push(highTom ? pads.hat : pads.tom);
  else if (kinds.has('hat')) out.push(pads.hat);
  return out;
}

/* ---------------------------------- toms ----------------------------------- */

/** A tom has to be struck this often before it counts as part of the kit. */
const MIN_TOM_HITS = 4;

/** General MIDI tom class -> 0 floor, 1 mid, 2 high; -1 for anything else. */
function tomRegister(cls: number): number {
  if (cls === 41 || cls === 43) return 0;
  if (cls === 45 || cls === 47) return 1;
  if (cls === 48 || cls === 50) return 2;
  return -1;
}

/**
 * Which tom classes are "high" in this song: those above the lowest tom it
 * really uses. Judged over the whole song, so one drum never changes lane from
 * fill to fill. A kit with one tom keeps it on the tom pad.
 */
export function highTomTest(events: readonly SourceEvent[]): (cls: number) => boolean {
  const hits = [0, 0, 0];
  for (const e of events) {
    const r = tomRegister(e.class ?? -1);
    if (r >= 0) hits[r]++;
  }
  const lowest = hits.findIndex((n) => n >= MIN_TOM_HITS);
  return lowest < 0 ? () => false : (cls) => tomRegister(cls) > lowest;
}

/* ------------------------------- crash riding ------------------------------ */

/** Crashes this far apart or less belong to one stretch (grid lines: one beat). */
const RIDE_GAP_LINES = 4;
/** This many in a stretch and the crash is keeping time, not accenting. */
const RIDE_MIN_CRASHES = 4;

/**
 * Grid lines where the drummer is riding the crash: a steady stream of crashes
 * with both kick and snare going underneath. A row of band stabs (crash and
 * kick only) is not riding, and keeps every chord.
 */
export function ridingCrashLines(
  hits: ReadonlyArray<{ i: number; on: boolean; kinds: ReadonlySet<DrumKind> }>,
): Set<number> {
  const riding = new Set<number>();
  const crashes = hits.filter((h) => h.on && h.kinds.has('crash')).map((h) => h.i);
  for (let from = 0, to = 1; to <= crashes.length; to++) {
    if (to < crashes.length && crashes[to] - crashes[to - 1] <= RIDE_GAP_LINES) continue;
    if (to - from >= RIDE_MIN_CRASHES) {
      const inside = hits.slice(crashes[from], crashes[to - 1] + 1).filter((h) => h.on);
      if (inside.some((h) => h.kinds.has('kick')) && inside.some((h) => h.kinds.has('snare'))) {
        for (const i of crashes.slice(from, to)) riding.add(i);
      }
    }
    from = to;
  }
  return riding;
}

/* ------------------------------- chord streams ----------------------------- */

/** Beat-time rounding: 8ths at exactly 120 BPM are not "faster than 120". */
const STREAM_SLACK_SEC = 0.005;

/**
 * Both thumbs cannot pump a fast stream of chords (8th-note crash and kick, a
 * floor-tom groove over a driving kick). As on guitar and piano, a chord close
 * behind the last one takes both thumbs only on a beat; the others keep one
 * pad, `chugLane`: the crash (an off-beat crash needs no kick under it), else
 * the snare, else the tom. `strikes` are in time order.
 */
export function chugChordStreams<T extends { t: number; lanes: number[]; beat: boolean; chugLane?: number }>(
  strikes: readonly T[],
): T[] {
  let last = -Infinity;
  return strikes.map((s) => {
    if (s.lanes.length < 2) return s;
    const close = s.t - last < CHORD_STREAM_SEC - STREAM_SLACK_SEC;
    last = s.t;
    return close && !s.beat && s.chugLane !== undefined ? { ...s, lanes: [s.chugLane] } : s;
  });
}

/* ---------------------------------- fills ---------------------------------- */

/**
 * No chords inside a fill: a tom struck in a fast run is one note, so the run
 * reads as movement down the kit and not as both thumbs hammering. A crash is
 * the landing of a fill and keeps its chord (it has no `fillLane`). `strikes`
 * are in time order.
 */
export function singleNoteFills<T extends { t: number; lanes: number[]; fillLane?: number }>(
  strikes: readonly T[],
): T[] {
  const fast = (a: T | undefined, b: T) => !!a && Math.abs(a.t - b.t) < DRUM_LIMITS.fastSec;
  return strikes.map((s, k) =>
    s.fillLane !== undefined && s.lanes.length > 1 && (fast(strikes[k - 1], s) || fast(strikes[k + 1], s))
      ? { ...s, lanes: [s.fillLane] }
      : s,
  );
}
