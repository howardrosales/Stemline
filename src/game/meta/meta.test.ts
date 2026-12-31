import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEMO_SONGS } from '../demoSongs';
import type { RunReport } from '../scoring/report';
import { applyRun, daysBetween, emptyCareer, liveStreak, withSetlist } from './career';
import { gradeFor, playerRating, stemLevel, stemLevels } from './grade';
import { judgePass, sectionsFor, trimSong } from './practice';

const song = DEMO_SONGS[0].song;
const songs = [{ id: song.id, title: song.title, stemCount: 5 }];

const report = (over: Partial<RunReport> = {}) =>
  ({ totalHits: 40, totalMissed: 2, bestStreak: 35, maxLayers: 2, stems: [], ...over }) as RunReport;

test('grades follow accuracy and are capped when too little was played', () => {
  assert.equal(gradeFor(0.99, 1), 'SS');
  assert.equal(gradeFor(0.95, 1), 'S');
  assert.equal(gradeFor(0.5, 1), 'D');
  assert.equal(gradeFor(1, 0.6), 'A');
  assert.equal(gradeFor(1, 0.1), 'C');
});

test('denser parts have higher levels and empty parts none', () => {
  const levels = stemLevels(song);
  assert.ok(levels.drums > levels.piano);
  assert.equal(stemLevel([]), 0);
});

test('rating grows with every extra song and counts the best first', () => {
  assert.equal(playerRating([]), 0);
  assert.equal(playerRating([undefined, 50]), 50);
  assert.ok(playerRating([50, 40]) > playerRating([50]));
});

test('streak continues daily, spends rest days, then resets', () => {
  let c = emptyCareer();
  for (let d = 1; d <= 5; d++) c = applyRun(c, `2026-03-0${d}`, report(), 'A', song.id).career;
  assert.equal(c.streak, 5);
  assert.equal(c.restDays, 1);
  // One missed day is covered by the banked rest day.
  assert.equal(liveStreak(c, '2026-03-07'), 5);
  c = applyRun(c, '2026-03-07', report(), 'A', song.id).career;
  assert.equal(c.streak, 6);
  assert.equal(c.restDays, 0);
  c = applyRun(c, '2026-03-20', report(), 'A', song.id).career;
  assert.equal(c.streak, 1);
  assert.equal(c.bestStreak, 6);
});

test('a second run on the same day does not add to the streak, a token run counts for nothing', () => {
  const first = applyRun(emptyCareer(), '2026-03-01', report(), 'A', song.id).career;
  assert.equal(applyRun(first, '2026-03-01', report(), 'A', song.id).career.streak, 1);
  assert.equal(applyRun(first, '2026-03-02', report({ totalHits: 3 }), 'A', song.id).career, first);
});

test('calendar days are counted across month ends', () => {
  assert.equal(daysBetween('2026-02-28', '2026-03-01'), 1);
});

test('the setlist is stable for a day and its goals complete once', () => {
  const c = withSetlist(emptyCareer(), '2026-03-01', songs, 0);
  assert.equal(c.goals.length, 3);
  assert.equal(withSetlist(c, '2026-03-01', songs, 0), c);
  const gain = applyRun(c, '2026-03-01', report(), 'A', song.id);
  assert.ok(gain.completed.includes(c.goals[0].label));
  assert.ok(!applyRun(gain.career, '2026-03-01', report(), 'A', song.id).completed.includes(c.goals[0].label));
});

test('a goal for a deleted song is replaced', () => {
  const c = withSetlist(emptyCareer(), '2026-03-01', songs, 0);
  const next = withSetlist(c, '2026-03-01', [{ id: 'other', title: 'Other', stemCount: 2 }], 0);
  assert.equal(next.goals[0].songId, 'other');
});

test('drill sections hold every note exactly once and leave the song alone', () => {
  const before = song.stems.drums.length;
  const total = sectionsFor(song).reduce((n, s) => n + trimSong(song, s).stems.drums.length, 0);
  assert.equal(total, before);
  assert.equal(song.stems.drums.length, before);
});

test('the drill speeds up, eases off, and ends only at full speed', () => {
  assert.equal(judgePass(0.7, 10, 0).rate, 0.8);
  assert.equal(judgePass(0.7, 7, 3).rate, 0.7);
  assert.equal(judgePass(0.7, 1, 9).rate, 0.6);
  assert.equal(judgePass(1, 10, 0).cleared, true);
  assert.equal(judgePass(0.9, 10, 0).cleared, false);
  assert.equal(judgePass(0.7, 0, 0).cleared, false);
});
