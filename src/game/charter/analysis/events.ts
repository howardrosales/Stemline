/** Cleans a stem's transcription before it is charted (charting-rules.md §2.8). */
import type { StemId } from '../../types';
import type { RawPitchedEvent } from './types';

interface TimedEvent {
  onset: number;
  velocity?: number;
  offset?: number;
}

/** Higher velocity, then (for pitched stems) longer duration. */
function isStronger(candidate: TimedEvent, existing: TimedEvent): boolean {
  const cv = candidate.velocity ?? 0;
  const ev = existing.velocity ?? 0;
  if (cv !== ev) return cv > ev;
  const duration = (e: TimedEvent) => (e.offset !== undefined ? e.offset - e.onset : 0);
  return duration(candidate) > duration(existing) + 1e-4;
}

/** Same pitch/class with onsets within `dedupeMs` -> keep only the stronger event. */
export function dedupeRawEvents<T extends TimedEvent>(
  events: readonly T[],
  keyFn: (e: T) => number,
  dedupeMs: number,
): T[] {
  const dedupeSec = dedupeMs / 1000;
  const kept: T[] = [];
  const keptIndicesByKey = new Map<number, number[]>();

  for (const ev of events) {
    const key = keyFn(ev);
    const seen = keptIndicesByKey.get(key);
    if (seen) {
      const dup = seen.find((i) => Math.abs(kept[i].onset - ev.onset) <= dedupeSec);
      if (dup !== undefined) {
        if (isStronger(ev, kept[dup])) kept[dup] = ev;
        continue;
      }
      seen.push(kept.length);
    } else {
      keptIndicesByKey.set(key, [kept.length]);
    }
    kept.push(ev);
  }
  return kept;
}

/** Events whose onsets fall within 45 ms of the first one in the group. */
function groupByRawOnset(events: readonly RawPitchedEvent[]): RawPitchedEvent[][] {
  const sorted = [...events].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  const groups: RawPitchedEvent[][] = [];
  for (const ev of sorted) {
    const prev = groups[groups.length - 1];
    if (prev && Math.abs(prev[0].onset - ev.onset) <= 0.045) prev.push(ev);
    else groups.push([ev]);
  }
  return groups;
}

/** Highest velocity; on a tie, the lower (fundamental) pitch. */
function strongestBassNote(group: readonly RawPitchedEvent[]): RawPitchedEvent {
  let best = group[0];
  for (const cur of group) {
    const curV = cur.velocity ?? 80;
    const bestV = best.velocity ?? 80;
    if (curV > bestV || (curV === bestV && cur.pitch < best.pitch)) best = cur;
  }
  return best;
}

/** Is `weaker` just an artifact of the acoustic note `primary`? */
function isOvertoneOf(weaker: RawPitchedEvent, primary: RawPitchedEvent): boolean {
  const diff = Math.abs(primary.pitch - weaker.pitch);
  // Unison/vibrato drift is always a duplicate detection.
  if (diff <= 1.8) return true;

  // Overtones (octaves, 3rd harmonics, 5ths) are quieter than the fundamental:
  // at least 12 velocity units lower.
  const isQuieter = (primary.velocity ?? 80) - (weaker.velocity ?? 80) >= 12;
  const isOctave = Math.abs(diff - 12) <= 1.2 || Math.abs(diff - 24) <= 1.2;
  const isCompoundFifth = Math.abs(diff - 19) <= 1.2;
  const isFifth = Math.abs(diff - 7) <= 0.8;
  return isQuieter && (isOctave || isCompoundFifth || isFifth);
}

function dropOvertones(group: readonly RawPitchedEvent[]): RawPitchedEvent[] {
  const dropped = new Set<RawPitchedEvent>();
  const byStrength = [...group].sort((a, b) => (b.velocity ?? 80) - (a.velocity ?? 80));

  for (let i = 0; i < byStrength.length; i++) {
    const primary = byStrength[i];
    if (dropped.has(primary)) continue;
    for (let j = i + 1; j < byStrength.length; j++) {
      const candidate = byStrength[j];
      if (!dropped.has(candidate) && isOvertoneOf(candidate, primary)) dropped.add(candidate);
    }
  }
  return group.filter((ev) => !dropped.has(ev));
}

/**
 * Prunes acoustic harmonic overtones and enforces monophonic purity:
 * - Bass: strictly monophonic. Rhythm-game bass highways are single-note driving
 *   lines; extra notes at one onset are transcription overtones or fret artifacts.
 * - Guitar, piano, other: drop octaves (+12, +24 st), compound fifths (+19 st),
 *   fifths (+7 st) with lower energy, and unison duplicates at the same onset.
 */
export function pruneHarmonicsAndOvertones(
  events: readonly RawPitchedEvent[],
  stem: StemId,
): RawPitchedEvent[] {
  if (events.length <= 1) return [...events];
  return groupByRawOnset(events).flatMap((group) => {
    if (group.length === 1) return group;
    return stem === 'bass' ? [strongestBassNote(group)] : dropOvertones(group);
  });
}
