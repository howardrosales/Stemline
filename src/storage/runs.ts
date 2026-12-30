/**
 * Loads what a run builds on and saves what it earned. What that is gets decided
 * in game/meta/runResult.ts. Tier unlocks are saved by the caller, which also
 * has to update the screen with them.
 */
import type { RunOutcome, SavedProgress } from '../game/meta/runResult';
import { loadCareer, saveCareer } from './career';
import { loadBestMissesMap, loadRecords, saveBestMisses, saveRecord } from './records';

export function loadProgress(): SavedProgress {
  return { records: loadRecords(), bestMisses: loadBestMissesMap(), career: loadCareer() };
}

export function saveRun({ record, bestMisses, career }: RunOutcome): void {
  if (record) saveRecord(record.key, record.value);
  if (bestMisses?.isNewBest) saveBestMisses(bestMisses.key, bestMisses.best);
  if (career) saveCareer(career);
}
