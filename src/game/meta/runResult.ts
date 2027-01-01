/**
 * What a finished run earns: grade, record, fewest misses and career XP.
 * Pure: everything it needs is passed in and nothing is saved (see
 * storage/runs.ts for that).
 */
import type { PlayableSongBundle } from '../../model/bundle';
import type { SongRecord } from '../../model/records';
import type { RunReport } from '../scoring/report';
import type { HighwaySong } from '../types';
import { Career, CareerGain, applyRun, setlistSongs, withSetlist } from './career';
import { RunGrade, gradeRun, nextTarget, typicalTargets } from './grade';
import { WeakSpot, weakSpot } from './practice';
import {
  BestMissesResult,
  RecordsMap,
  compareMisses,
  mergeRun,
  ratingOf,
  recordFor,
  recordKey,
} from './records';

/** Everything the results screen shows. */
export interface RunResult {
  report: RunReport;
  previous: SongRecord | null;
  record: SongRecord | null;
  duration: number;
  meta?: {
    run: RunGrade;
    rating: number;
    ratingGain: number;
    /** The next mark within reach, in words. */
    target: string | null;
    gain: CareerGain;
    weak: WeakSpot | null;
  };
}

/** What the player had saved before this run. */
export interface SavedProgress {
  records: RecordsMap;
  /** Fewest misses so far, by record key. */
  bestMisses: Record<string, number>;
  career: Career;
}

export interface FinishedRun {
  song: HighwaySong;
  report: RunReport;
  /** Song time the run ended at. */
  duration: number;
  library: readonly PlayableSongBundle[];
  saved: SavedProgress;
  /** The player's local date, YYYY-MM-DD. */
  today: string;
  /** Timestamp kept with the record. */
  now: number;
}

export interface RunOutcome {
  result: RunResult;
  /** What to store; null where this run changes nothing. */
  record: { key: string; value: SongRecord } | null;
  bestMisses: (BestMissesResult & { key: string }) | null;
  career: Career | null;
}

export function workOutRun({
  song,
  report,
  duration,
  library,
  saved,
  today,
  now,
}: FinishedRun): RunOutcome {
  const run = gradeRun(song, report, duration);
  const key = recordKey(song);
  const previous = recordFor(saved.records, song);
  // A run with nothing hit is not worth recording.
  const counts = report.totalHits > 0;
  const record = counts ? { key, value: mergeRun(song, previous, report, run, now) } : null;

  const ratingBefore = ratingOf(saved.records);
  const rating = record ? ratingOf({ ...saved.records, [key]: record.value }) : ratingBefore;

  const gain = applyRun(
    withSetlist(saved.career, today, setlistSongs(library), ratingBefore),
    today,
    report,
    run.grade,
    song.id
  );

  return {
    result: {
      report,
      previous,
      record: record ? record.value : previous,
      duration,
      meta: {
        run,
        rating,
        ratingGain: rating - ratingBefore,
        target: nextTarget(report, run, typicalTargets(song)),
        gain,
        weak: weakSpot(song, report.targets),
      },
    },
    record,
    bestMisses: counts
      ? { key, ...compareMisses(saved.bestMisses[key] ?? null, report.totalMissed) }
      : null,
    career: gain.xp > 0 ? gain.career : null,
  };
}
