/**
 * Which tier of each song is unlocked and which one the player picked.
 *
 * An unlock is earned once and kept: re-charting a song clears its scores, not
 * what the player showed they can do. Picking a tier never happens on its own.
 */
import { FULL_PARTICIPATION, GRADE_AT, GRADE_ORDER } from '../game/meta/grade';
import type { Tier } from '../game/tiers';
import type { RecordsMap } from './runRecords';

const KEY = 'stemline-tiers-v1';
/** Fewest hits for a run to count towards an unlock (as for Full combo). */
export const UNLOCK_MIN_HITS = 20;
export const UNLOCK_ACCURACY = GRADE_AT.A;

export interface TierPrefs {
  chosen: Record<string, Tier>;
  unlocked: Record<string, Tier>;
}

const isTier = (v: unknown): v is Tier => v === 1 || v === 2 || v === 3;

function clean(map: unknown): Record<string, Tier> {
  const out: Record<string, Tier> = {};
  if (map && typeof map === 'object') {
    for (const [id, tier] of Object.entries(map)) if (isTier(tier)) out[id] = tier;
  }
  return out;
}

export function saveTierPrefs(prefs: TierPrefs): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Private mode / quota: the choice lasts for this session.
  }
}

/**
 * On the first visit with tiers, songs already played to grade A or better get
 * Encore straight away: that mastery was earned.
 */
export function loadTierPrefs(records: RecordsMap): TierPrefs {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TierPrefs>;
      return { chosen: clean(parsed.chosen), unlocked: clean(parsed.unlocked) };
    }
  } catch {
    return { chosen: {}, unlocked: {} };
  }
  const prefs: TierPrefs = { chosen: {}, unlocked: {} };
  for (const [id, record] of Object.entries(records)) {
    if (record.grade && GRADE_ORDER.indexOf(record.grade) >= GRADE_ORDER.indexOf('A')) {
      prefs.unlocked[id] = 2;
    }
  }
  saveTierPrefs(prefs);
  return prefs;
}

export const unlockedTier = (prefs: TierPrefs, songId: string): Tier => prefs.unlocked[songId] ?? 1;

/** The tier that will play: the pick, limited to what is unlocked and exists. */
export function playTier(prefs: TierPrefs, songId: string, available: readonly Tier[]): Tier {
  const limit = Math.min(prefs.chosen[songId] ?? 1, unlockedTier(prefs, songId));
  return available.reduce<Tier>((best, t) => (t <= limit && t > best ? t : best), 1);
}

export function chooseTier(prefs: TierPrefs, songId: string, tier: Tier): TierPrefs {
  return { ...prefs, chosen: { ...prefs.chosen, [songId]: tier } };
}

export function forgetSongTier(prefs: TierPrefs, songId: string): TierPrefs {
  const chosen = { ...prefs.chosen };
  const unlocked = { ...prefs.unlocked };
  delete chosen[songId];
  delete unlocked[songId];
  return { chosen, unlocked };
}

export interface RunProof {
  accuracy: number;
  participation: number;
  hits: number;
}

export function qualifies(run: RunProof): boolean {
  return (
    run.accuracy >= UNLOCK_ACCURACY &&
    run.participation >= FULL_PARTICIPATION &&
    run.hits >= UNLOCK_MIN_HITS
  );
}

/** Applies a finished run. `opened` is the tier it has just unlocked, if any. */
export function applyUnlock(
  prefs: TierPrefs,
  songId: string,
  played: Tier,
  available: readonly Tier[],
  run: RunProof
): { prefs: TierPrefs; opened: Tier | null } {
  const next = (played + 1) as Tier;
  if (played >= 3 || !available.includes(next) || unlockedTier(prefs, songId) >= next || !qualifies(run)) {
    return { prefs, opened: null };
  }
  return { prefs: { ...prefs, unlocked: { ...prefs.unlocked, [songId]: next } }, opened: next };
}
