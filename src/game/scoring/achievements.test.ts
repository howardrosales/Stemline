import assert from 'node:assert/strict';
import test from 'node:test';
import { loadRecords, saveRecord } from '../../storage/records';
import { mergeRun, recordFor, recordKey } from '../meta/records';
import { DEMO_SONGS } from '../demoSongs';
import { FEAT_RULES, featStatus, songLimits, stemGoals, suggestedGoals } from './achievements';
import { RunReport, buildReport } from './report';
import { HighwaySong } from '../types';
import { RunScorer } from './scorer';

const song = DEMO_SONGS[0].song;

function installStorage() {
  const data = new Map<string, string>();
  Object.assign(globalThis, {
    window: {
      localStorage: {
        getItem: (k: string) => data.get(k) ?? null,
        setItem: (k: string, v: string) => void data.set(k, v),
      },
    },
  });
}

/** Hits every note of one stem dead on. */
function perfectRun() {
  const stem = songLimits(song).stems[0];
  const scorer = new RunScorer(song, stem);
  for (const n of song.stems[stem]) {
    scorer.apply([
      {
        type: 'hit', stem, lanes: [n.lane], songTime: n.spotTime, noteTime: n.spotTime, chord: false,
        timingDelta: 0, changedNotes: [{ id: n.id, status: 'hit' }],
      },
    ]);
  }
  scorer.finish(song.duration);
  return { stem, report: buildReport(scorer) };
}

/** Records a finished run, as the game does. */
const commitRun = (chart: HighwaySong, report: RunReport) =>
  saveRecord(recordKey(chart), mergeRun(chart, recordFor(loadRecords(), chart), report));

test('an unplayed song already lists what there is to achieve', () => {
  const feats = featStatus(song, null);
  assert.equal(feats.length, FEAT_RULES.length);
  assert.ok(feats.every((f) => !f.earned));
  assert.ok(stemGoals(song, null).every((s) => s.masteryNotes === Math.ceil(s.notes / 2)));
  assert.ok(suggestedGoals(song, null, undefined).length > 0);
});

test('feats, mastery and the last run are kept, and survive a worse run', () => {
  installStorage();
  const { stem, report } = perfectRun();
  for (const feat of report.feats) assert.ok(FEAT_RULES.some((r) => r.name === feat.name), feat.name);
  commitRun(song, report);
  const worse = { ...report, score: 1, feats: [], stems: report.stems.map((s) => ({ ...s, mastered: false })) };
  commitRun(song, worse);

  const record = recordFor(loadRecords(), song);
  assert.ok(record);
  assert.equal(record.last?.score, 1);
  assert.equal(record.bestScore, report.score);
  for (const feat of report.feats) assert.ok(record.feats?.includes(feat.name));
  assert.equal(stemGoals(song, record).find((s) => s.stem === stem)?.mastered, true);
});

test('records from before feats were saved still show what they prove', () => {
  installStorage();
  const { report } = perfectRun();
  commitRun(song, report);
  const old = recordFor(loadRecords(), song)!;
  delete old.feats;
  delete old.last;
  old.bestStreak = 120;
  old.bestLayers = songLimits(song).stems.length;
  const earned = featStatus(song, old).filter((f) => f.earned).map((f) => f.name);
  assert.deepEqual(earned, ['Long ride', 'Full Band']);
});
