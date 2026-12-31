/**
 * Earlier versions had a fifth highway, "other". Its audio still plays, as
 * backing (see BACKING_IDS), but it has no notes, chart or bests any more. This
 * reads what was saved or packed back then as a four-part song. Data that never
 * had the fifth part comes back untouched.
 */
import type { AnalysisJson } from './analysis';
import type { SongRecord } from './records';
import type { HighwaySong } from './song';

const RETIRED = 'other';

function without<T extends object>(byStem: T): T {
  if (!(RETIRED in byStem)) return byStem;
  const rest = { ...byStem } as Record<string, unknown>;
  delete rest[RETIRED];
  return rest as T;
}

export function songWithoutRetiredStem(song: HighwaySong): HighwaySong {
  const stems = without(song.stems);
  return stems === song.stems ? song : { ...song, stems };
}

/** Drops the fifth part's notes, loudness and transcriber from an analysis.json. */
export function playableOnly(analysis: AnalysisJson): AnalysisJson {
  return {
    ...analysis,
    events: without(analysis.events),
    ...(analysis.stemEnergy ? { stemEnergy: without(analysis.stemEnergy) } : {}),
    ...(analysis.engines ? { engines: without(analysis.engines) } : {}),
  };
}

/**
 * A record names its chart by the note count of every part, so a five-part one
 * would no longer match its song and the bests would silently disappear.
 */
export function recordWithoutRetiredStem(record: SongRecord): SongRecord {
  const counts = record.chart.split('.');
  if (counts.length !== 5) return record;
  const parts = counts.slice(0, 4);
  const playable = parts.filter((n) => n !== '0').length;
  const kept = (stem: string) => stem !== RETIRED;
  const { last } = record;
  return {
    ...record,
    chart: parts.join('.'),
    bestLayers: Math.min(record.bestLayers, playable),
    mastered: record.mastered.filter(kept),
    stemAccuracy: without(record.stemAccuracy),
    ...(record.weak ? { weak: record.weak.filter((spot) => kept(spot.stem)) } : {}),
    ...(last
      ? {
          last: {
            ...last,
            maxLayers: Math.min(last.maxLayers, playable),
            style: last.style === 'Other loyalist' ? 'Session player' : last.style,
            stems: (last.stems ?? []).filter((s) => kept(s.stem)),
          },
        }
      : {}),
  };
}
