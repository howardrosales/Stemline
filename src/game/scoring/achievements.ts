/**
 * What a song offers to achieve, and how far the player has got. Read from the chart
 * and the saved record only, so the song menu can show it before anything is played.
 * The rules themselves live in scorer.ts and report.ts.
 */
import type { SongRecord } from '../../audio/runRecords';
import { HighwaySong, SPATIAL_STEM_ORDER, STEM_LABELS, StemId } from '../types';
import { MASTERY_ACCURACY, MASTERY_COVERAGE } from './report';
import { lockHitsNeeded } from './scorer';

export interface SongLimits {
  stems: StemId[];
  /** Upper bound on separately judged hits in one run, switching stems freely. */
  targets: number;
  sustains: number;
}

export function songLimits(song: HighwaySong): SongLimits {
  const stems = SPATIAL_STEM_ORDER.filter((s) => song.stems[s].length > 0);
  const busiest = new Map<number, number>();
  let sustains = 0;
  for (const stem of stems) {
    const at = new Map<number, Set<string>>();
    for (const note of song.stems[stem]) {
      const key = Math.round(note.spotTime * 200);
      const set = at.get(key) ?? new Set<string>();
      set.add(note.chordId ?? note.id);
      at.set(key, set);
      if (note.type === 'hold') sustains += 1;
    }
    for (const [key, set] of at) busiest.set(key, Math.max(busiest.get(key) ?? 0, set.size));
  }
  let targets = 0;
  for (const n of busiest.values()) targets += n;
  return { stems, targets, sustains };
}

interface FeatRule {
  /** Must match the feat names produced by buildReport(). */
  name: string;
  how: string;
  /** Why this chart can never award it, or null if it can. */
  blocked: (limits: SongLimits) => string | null;
}

const needTargets = (n: number) => (l: SongLimits) =>
  l.targets < n ? `Needs ${n} hits; this chart has at most ${l.targets}` : null;

export const FEAT_RULES: readonly FeatRule[] = [
  { name: 'Clean take', how: '30+ hits with no misses, drops or bad strums', blocked: needTargets(30) },
  { name: 'Deep pocket', how: '30+ hits, 70% of them Pocket', blocked: needTargets(30) },
  { name: 'Long ride', how: 'Reach a 100 note streak', blocked: needTargets(100) },
  {
    name: 'Iron grip',
    how: 'Play 5+ sustains and carry every one',
    blocked: (l) => (l.sustains < 5 ? 'Fewer than 5 sustains in this chart' : null),
  },
  {
    name: 'Multi-instrumentalist',
    how: 'Lock every stem at least once in one run',
    blocked: (l) => (l.stems.length < 2 ? 'This song has only one stem' : null),
  },
  {
    name: 'Full Band',
    how: 'Have every stem locked at the same time',
    blocked: (l) => (l.stems.length < 3 ? 'Needs at least 3 stems' : null),
  },
];

export interface FeatStatus {
  name: string;
  how: string;
  earned: boolean;
  blocked: string | null;
}

export function featStatus(song: HighwaySong, record: SongRecord | null): FeatStatus[] {
  const limits = songLimits(song);
  const earned = new Set(record?.feats ?? []);
  // Records saved before feats were kept still prove these two.
  if (record && record.bestStreak >= 100) earned.add('Long ride');
  if (record && limits.stems.length >= 3 && record.bestLayers >= limits.stems.length) {
    earned.add('Full Band');
  }
  return FEAT_RULES.map((rule) => ({
    name: rule.name,
    how: rule.how,
    earned: earned.has(rule.name),
    blocked: earned.has(rule.name) ? null : rule.blocked(limits),
  }));
}

export interface StemGoal {
  stem: StemId;
  notes: number;
  /** Notes that must be hit in one run to count for mastery. */
  masteryNotes: number;
  lockHits: number;
  bestAccuracy: number | null;
  mastered: boolean;
}

export function stemGoals(song: HighwaySong, record: SongRecord | null): StemGoal[] {
  return songLimits(song).stems.map((stem) => {
    const notes = song.stems[stem].length;
    return {
      stem,
      notes,
      masteryNotes: Math.ceil(notes * MASTERY_COVERAGE),
      lockHits: lockHitsNeeded(notes),
      bestAccuracy: record?.stemAccuracy[stem] ?? null,
      mastered: record?.mastered.includes(stem) ?? false,
    };
  });
}

/** Up to three things worth trying, judged against everything on record. */
export function suggestedGoals(
  song: HighwaySong,
  record: SongRecord | null,
  fewestMisses: number | undefined
): string[] {
  const stems = stemGoals(song, record);
  const accuracy = `${Math.round(MASTERY_ACCURACY * 100)}%`;
  if (!record) {
    const easiest = [...stems].sort((a, b) => a.notes - b.notes)[0];
    const goals = ['Finish a run to put your first score on the board.'];
    if (easiest) {
      goals.push(`Lock ${STEM_LABELS[easiest.stem]}: ${easiest.lockHits} clean hits in a row on that stem.`);
      goals.push(
        `Master ${STEM_LABELS[easiest.stem]}: hit ${easiest.masteryNotes} of ${easiest.notes} notes at ${accuracy} accuracy.`
      );
    }
    return goals;
  }

  const goals: string[] = [];
  const next = stems
    .filter((s) => !s.mastered)
    .sort((a, b) => (b.bestAccuracy ?? 0) - (a.bestAccuracy ?? 0) || a.notes - b.notes)[0];
  if (next) {
    const now = next.bestAccuracy === null ? '' : ` Your best is ${Math.floor(next.bestAccuracy * 100)}%.`;
    goals.push(
      `Master ${STEM_LABELS[next.stem]}: hit ${next.masteryNotes} of ${next.notes} notes at ${accuracy} accuracy.${now}`
    );
  }
  if (stems.length > 1 && record.bestLayers < stems.length) {
    goals.push(
      record.bestLayers === 0
        ? 'Lock a stem by filling its meter. Each lock adds 1× to everything.'
        : `Keep ${record.bestLayers + 1} stems locked at once (your best: ${record.bestLayers}).`
    );
  }
  const feat = featStatus(song, record).find((f) => !f.earned && !f.blocked);
  if (feat) goals.push(`Earn ${feat.name}: ${feat.how.charAt(0).toLowerCase()}${feat.how.slice(1)}.`);
  if (goals.length < 3 && fewestMisses !== undefined && fewestMisses > 0) {
    goals.push(`Miss fewer than ${fewestMisses}.`);
  }
  if (goals.length === 0) goals.push(`Beat ${record.bestScore.toLocaleString('en-US')} with a different route.`);
  return goals.slice(0, 3);
}
