import { recordFor, recordKey } from '../../game/meta/records';
import type { PlayableSongBundle } from '../../model/bundle';
import { Career, applyRun, localDay, withSetlist } from '../../game/meta/career';
import { TierPrefs, applyUnlock, unlockedTier } from '../../game/meta/tierPrefs';
import { gradeRun, nextTarget, typicalTargets } from '../../game/meta/grade';
import { weakSpot } from '../../game/meta/practice';
import { buildReport } from '../../game/scoring/report';
import type { RunScorer } from '../../game/scoring/scorer';
import { bundleArrangements } from '../../game/tierEvents';
import type { Tier } from '../../game/tiers';
import type { EngineState } from '../../game/types';
import { loadCareer, saveCareer } from '../../storage/career';
import { BestMissesResult, commitRun, loadRecords, saveBestMisses } from '../../storage/records';
import type { RunResult } from '../ResultsScreen';
import { ratingOf, setlistSongs } from './helpers';

interface FinishedRun {
  song: EngineState['song'];
  scorer: RunScorer;
  /** Song time the run ended at. */
  duration: number;
  bundle: PlayableSongBundle;
  library: readonly PlayableSongBundle[];
  tierPrefs: TierPrefs;
}

/**
 * Scores a completed run and saves what it earned: record, fewest misses, career
 * XP and tier unlock. Returns what changed so the screen can show it; a new tier
 * unlock is returned for the caller to commit.
 */
export function finishRun({ song, scorer, duration, bundle, library, tierPrefs }: FinishedRun) {
  scorer.finish(duration);
  const report = buildReport(scorer);
  // A run with nothing played is not worth recording.
  const run = gradeRun(song, report, duration);
  const ratingBefore = ratingOf(loadRecords());
  const saved = report.totalHits > 0 ? commitRun(song, report, run) : null;
  const rating = ratingOf(loadRecords());
  const today = localDay();
  const gain = applyRun(
    withSetlist(loadCareer(), today, setlistSongs(library), ratingBefore),
    today,
    report,
    run.grade,
    song.id
  );
  let career: Career | null = null;
  if (gain.xp > 0) {
    saveCareer(gain.career);
    career = gain.career;
  }

  const played: Tier = song.tier ?? 1;
  const { available } = bundleArrangements(bundle);
  let best: { key: string; result: BestMissesResult } | null = null;
  let unlockedPrefs: TierPrefs | null = null;
  let opened: Tier | null = null;
  if (saved) {
    const key = recordKey(song);
    best = { key, result: saveBestMisses(key, report.totalMissed) };
    const unlock = applyUnlock(tierPrefs, song.id, played, available, {
      accuracy: report.accuracy,
      participation: run.participation,
      hits: report.totalHits,
    });
    opened = unlock.opened;
    if (opened) unlockedPrefs = unlock.prefs;
  }

  const upNext = (played + 1) as Tier;
  const result: RunResult = {
    report,
    previous: saved ? saved.previous : recordFor(loadRecords(), song),
    record: saved ? saved.record : recordFor(loadRecords(), song),
    duration,
    meta: {
      run,
      rating,
      ratingGain: rating - ratingBefore,
      target: nextTarget(report, run, typicalTargets(song)),
      gain,
      weak: weakSpot(song, report.targets),
      tier: {
        played,
        opened,
        locked:
          played < 3 &&
          available.includes(upNext) &&
          unlockedTier(unlockedPrefs ?? tierPrefs, song.id) < upNext
            ? upNext
            : null,
      },
    },
  };

  return { result, saved: saved !== null, best, career, unlockedPrefs };
}
