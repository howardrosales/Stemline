/**
 * The finished chart travels inside a shared song's analysis.json, so whoever gets
 * it plays exactly the notes the sharer plays. It comes from other people, so
 * every field is checked; anything unexpected means "chart it from the audio".
 */
import { CHARTER_VERSION } from '../game/charter/charterVersion';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from '../game/types';

export interface SharedChart {
  charterVersion: number;
  chartRevision?: number;
  nativeLaneCount: LaneCount;
  bpm: number;
  beats: number[];
  downbeats: number[];
  stems: Record<StemId, ChartNote[]>;
}

const MAX_NOTES_PER_STEM = 20_000;

/** Undefined for charts the audio engines did not make: the receiver can do better. */
export function packChart(song: HighwaySong): SharedChart | undefined {
  if (song.charterVersion !== CHARTER_VERSION) return undefined;
  return {
    charterVersion: song.charterVersion,
    ...(song.chartRevision ? { chartRevision: song.chartRevision } : {}),
    nativeLaneCount: song.nativeLaneCount ?? 5,
    bpm: song.bpm,
    beats: song.beats,
    downbeats: song.downbeats,
    stems: song.stems,
  };
}

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

export function unpackChart(raw: unknown): SharedChart | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const chart = raw as Partial<SharedChart>;
  const lanes = chart.nativeLaneCount;
  if (chart.charterVersion !== CHARTER_VERSION || (lanes !== 4 && lanes !== 5)) return undefined;
  if (!isTime(chart.bpm) || chart.bpm === 0 || !chart.stems) return undefined;
  if (![chart.beats, chart.downbeats].every((list) => Array.isArray(list) && list.every(isTime))) return undefined;

  const stems = {} as Record<StemId, ChartNote[]>;
  let total = 0;
  for (const stem of SPATIAL_STEM_ORDER) {
    const notes: unknown = chart.stems[stem];
    if (!Array.isArray(notes) || notes.length > MAX_NOTES_PER_STEM) return undefined;
    const clean: ChartNote[] = [];
    for (const n of notes as Array<Partial<ChartNote> | null>) {
      if (
        !n ||
        typeof n.id !== 'string' ||
        !isTime(n.spotTime) ||
        !isTime(n.length) ||
        !Number.isInteger(n.lane) ||
        n.lane! < 0 ||
        n.lane! >= lanes ||
        (n.type !== 'tap' && n.type !== 'hold')
      ) {
        return undefined;
      }
      clean.push({
        id: n.id,
        stem,
        spotTime: n.spotTime,
        lane: n.lane!,
        type: n.type,
        length: n.length,
        ...(typeof n.chordId === 'string' ? { chordId: n.chordId } : {}),
      });
    }
    total += clean.length;
    stems[stem] = clean;
  }
  if (total === 0) return undefined;

  return {
    charterVersion: chart.charterVersion,
    ...(Number.isInteger(chart.chartRevision) ? { chartRevision: chart.chartRevision } : {}),
    nativeLaneCount: lanes,
    bpm: chart.bpm,
    beats: chart.beats!,
    downbeats: chart.downbeats!,
    stems,
  };
}
