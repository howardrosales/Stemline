/**
 * What a finished run earns: grade, record, fewest misses, career XP and tier
 * unlock. Pure: everything it needs is passed in and nothing is saved (see
 * storage/runs.ts for that).
 */
import type { PlayableSongBundle } from '../../model/bundle';
import type { SongRecord } from '../../model/records';
import type { RunReport } from '../scoring/report';
import { bundleArrangements } from '../tierEvents';
import type { Tier } from '../tiers';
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
import { TierPrefs, applyUnlock, unlockedTier } from './tierPrefs';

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
    tier: {
      /** The tier this run was played on. */
      played: Tier;
      /** Just unlocked by this run. */
      opened: Tier | null;
      /** The next tier, when this song has one and it is still closed. */
      locked: Tier | null;
    };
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
  bundle: PlayableSongBundle;
  library: readonly PlayableSongBundle[];
  tierPrefs: TierPrefs;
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
  /** The new tier preferences, when this run unlocked a tier. */
  unlockedPrefs: TierPrefs | null;
}

export function workOutRun({
  song,
  report,
  duration,
  bundle,
  library,
  tierPrefs,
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

  const played: Tier = song.tier ?? 1;
  const upNext = (played + 1) as Tier;
  const { available } = bundleArrangements(bundle);
  const unlock = counts
    ? applyUnlock(tierPrefs, song.id, played, available, {
        accuracy: report.accuracy,
        participation: run.participation,
        hits: report.totalHits,
      })
    : { prefs: tierPrefs, opened: null };
  const stillLocked =
    played < 3 && available.includes(upNext) && unlockedTier(unlock.prefs, song.id) < upNext;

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
        tier: { played, opened: unlock.opened, locked: stillLocked ? upNext : null },
      },
    },
    record,
    bestMisses: counts
      ? { key, ...compareMisses(saved.bestMisses[key] ?? null, report.totalMissed) }
      : null,
    career: gain.xp > 0 ? gain.career : null,
    unlockedPrefs: unlock.opened ? unlock.prefs : null,
  };
}
