/**
 * What a charter hears that the class numbers alone get wrong. Runs on the
 * transcription before any note is placed, and only ever renames a hit: none is
 * added, moved or removed.
 *
 *   - A ride taken for a crash. The Kaggle script takes cymbals from ADTOF,
 *     whose one cymbal class covers ride and crash; a stroke the second model
 *     did not also hear is written as a crash. Inside a ride pattern that put
 *     random two-thumb chords and a jumping lane into a steady groove.
 *   - A part with no drum kit (congas, shaker, cowbell). Hand percussion has no
 *     lane, so such a stem charted as silence.
 */
import type { SourceEvent } from './common';
import { eventKind } from './drums';
import { hasSecondOpinion } from './handRules';

/** What the script writes for a cymbal only ADTOF heard. */
const UNSURE_CYMBAL = 49;
const RIDE: ReadonlySet<number> = new Set([51, 53, 59]);
const AS_RIDE = 51;
/** Ride strokes are looked for this many beats either side. */
const RIDE_REACH_BEATS = 4;
/** This many of them and the drummer is on the ride. */
const RIDE_MIN_NEAR = 2;

/** Fewer kit hits than this (or than a tenth of the percussion): there is no kit. */
const MIN_KIT_HITS = 8;
/** Fewest percussion strokes worth a highway of their own. */
const MIN_PERCUSSION = 16;
/** Bongos, congas and timbales: struck like drums, charted on the tom pad. */
const HAND_DRUMS: ReadonlySet<number> = new Set([60, 61, 62, 63, 64, 65, 66]);
/** Tambourine, cowbell, agogo, shakers, guiro, claves, blocks, triangle: they keep time. */
const TIME_KEEPERS: ReadonlySet<number> = new Set([54, 56, 67, 68, 69, 70, 73, 74, 75, 76, 77, 80, 81]);
const AS_TOM = 47;
const AS_HAT = 42;

/**
 * A crash that one model heard, off the bar line, among ride strokes, is the
 * ride. On the bar line it stays a crash: that is where a real accent lands.
 */
function ridesNotCrashes(
  events: readonly SourceEvent[],
  barTimes: readonly number[],
  period: number,
): readonly SourceEvent[] {
  // Without a second model every cymbal is "one model only": nothing to go by.
  if (!hasSecondOpinion(events)) return events;
  const rides = events.flatMap((e) => (RIDE.has(e.class ?? -1) ? [e.onset] : [])).sort((a, b) => a - b);
  if (rides.length < RIDE_MIN_NEAR) return events;
  const reach = period * RIDE_REACH_BEATS;
  const onBarLine = Math.min(0.07, period / 8);
  let changed = false;
  const out = events.map((e) => {
    if (e.class !== UNSURE_CYMBAL || e.agree !== 1) return e;
    if (barTimes.some((b) => Math.abs(b - e.onset) <= onBarLine)) return e;
    let lo = 0;
    let hi = rides.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rides[mid] < e.onset - reach) lo = mid + 1;
      else hi = mid;
    }
    // The RIDE_MIN_NEAR-th ride from the window's start must still be inside it.
    const last = rides[lo + RIDE_MIN_NEAR - 1];
    if (last === undefined || last > e.onset + reach) return e;
    changed = true;
    return { ...e, class: AS_RIDE };
  });
  return changed ? out : events;
}

/** Percussion takes the kit's pads, only when the whole song has no kit to play. */
function percussionWhenNoKit(events: readonly SourceEvent[]): readonly SourceEvent[] {
  let kit = 0;
  let percussion = 0;
  for (const e of events) {
    const cls = e.class ?? -1;
    if (eventKind(cls)) kit++;
    else if (HAND_DRUMS.has(cls) || TIME_KEEPERS.has(cls)) percussion++;
  }
  if (percussion < MIN_PERCUSSION || kit >= Math.max(MIN_KIT_HITS, percussion * 0.1)) return events;
  return events.map((e) => {
    const cls = e.class ?? -1;
    if (HAND_DRUMS.has(cls)) return { ...e, class: AS_TOM };
    if (TIME_KEEPERS.has(cls)) return { ...e, class: AS_HAT };
    return e;
  });
}

/**
 * The transcription as the drum chart reads it. `barTimes` are the bar lines
 * (s), `period` the seconds per beat. Returns `events` itself when nothing changes.
 */
export function readDrumKit(
  events: readonly SourceEvent[],
  barTimes: readonly number[],
  period: number,
): readonly SourceEvent[] {
  return percussionWhenNoKit(ridesNotCrashes(events, barTimes, period));
}
