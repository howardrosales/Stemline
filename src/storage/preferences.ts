/**
 * Reads and writes what the player chose: settings, scroll speeds, tier picks,
 * the next menu scene and the shared library's access codes.
 * The rules behind them live in game/meta/.
 */
import {
  BASE_SPEED,
  ScrollPrefs,
  clampSpeed,
  forgetSongSpeed,
  isSpeed,
} from '../game/meta/scrollSpeed';
import { TierPrefs, forgetSongTier, tierPrefsFromRecords } from '../game/meta/tierPrefs';
import type { RecordsMap } from '../game/meta/records';
import type { Tier } from '../game/tiers';
import type { LaneCount } from '../game/types';
import { STORAGE_KEYS } from './keys';

// --- General settings -------------------------------------------------------

export interface UserPrefs {
  scrollSpeed: number;
  laneCount: LaneCount;
  lastSongId?: string;
  /** Timing calibration in ms. Positive = taps arrive late. */
  inputOffsetMs?: number;
  /** true = draw and judge against what is heard, not the raw audio clock. */
  latencySync?: boolean;
  /** false = calm, static venue backgrounds. */
  venueMotion?: boolean;
  /** false = one steady scroll speed, with no section speed-up. */
  sectionFlow?: boolean;
}

const DEFAULT_PREFS: UserPrefs = {
  scrollSpeed: BASE_SPEED,
  laneCount: 4,
};

const sanitizeScrollSpeed = (v: unknown): number =>
  isSpeed(v) ? clampSpeed(v) : DEFAULT_PREFS.scrollSpeed;

export function clampInputOffsetMs(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.min(150, Math.max(-150, Math.round(v / 5) * 5));
}

/** Optional settings are only present once the player has changed them. */
function optionalPrefs(p: Partial<UserPrefs>): Partial<UserPrefs> {
  const out: Partial<UserPrefs> = {};
  if (p.inputOffsetMs !== undefined) out.inputOffsetMs = clampInputOffsetMs(p.inputOffsetMs);
  if (typeof p.latencySync === 'boolean') out.latencySync = p.latencySync;
  if (typeof p.venueMotion === 'boolean') out.venueMotion = p.venueMotion;
  if (typeof p.sectionFlow === 'boolean') out.sectionFlow = p.sectionFlow;
  return out;
}

function sanitizeLaneCount(v: unknown): LaneCount {
  return v === 5 ? 5 : 4;
}

export function loadUserPrefs(): UserPrefs {
  if (typeof window === 'undefined') return { ...DEFAULT_PREFS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.prefs);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      scrollSpeed: sanitizeScrollSpeed(parsed.scrollSpeed),
      laneCount: sanitizeLaneCount(parsed.laneCount),
      lastSongId: typeof parsed.lastSongId === 'string' ? parsed.lastSongId : undefined,
      ...optionalPrefs(parsed),
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveUserPrefs(patch: Partial<UserPrefs>): void {
  if (typeof window === 'undefined') return;
  try {
    const current = loadUserPrefs();
    const next: UserPrefs = {
      scrollSpeed: patch.scrollSpeed !== undefined ? sanitizeScrollSpeed(patch.scrollSpeed) : current.scrollSpeed,
      laneCount: patch.laneCount !== undefined ? sanitizeLaneCount(patch.laneCount) : current.laneCount,
      lastSongId: patch.lastSongId !== undefined ? patch.lastSongId : current.lastSongId,
      ...optionalPrefs({ ...current, ...patch }),
    };
    window.localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify(next));
  } catch {
    // Ignore storage unavailability (private mode / quota)
  }
}

// --- Scroll speed -----------------------------------------------------------

export function loadScrollPrefs(): ScrollPrefs {
  const empty: ScrollPrefs = { all: null, bySong: {} };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.scroll);
    if (!raw) {
      // Before per-song speeds there was one slider. Anything other than the old
      // default was chosen on purpose, so keep it for every song.
      const old = loadUserPrefs().scrollSpeed;
      return old === BASE_SPEED ? empty : { all: clampSpeed(old), bySong: {} };
    }
    const parsed = JSON.parse(raw) as Partial<ScrollPrefs> | null;
    const bySong: Record<string, number> = {};
    for (const [id, v] of Object.entries(parsed?.bySong ?? {})) {
      if (isSpeed(v)) bySong[id] = clampSpeed(v);
    }
    return { all: isSpeed(parsed?.all) ? clampSpeed(parsed.all) : null, bySong };
  } catch {
    return empty;
  }
}

export function saveScrollPrefs(prefs: ScrollPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.scroll, JSON.stringify(prefs));
  } catch {
    // Storage unavailable (private mode / quota): the choice lasts for this session.
  }
}

export function deleteSongSpeed(songId: string): void {
  const prefs = loadScrollPrefs();
  if (prefs.bySong[songId] === undefined) return;
  saveScrollPrefs(forgetSongSpeed(prefs, songId));
}

// --- Difficulty tiers -------------------------------------------------------

const isTier = (v: unknown): v is Tier => v === 1 || v === 2 || v === 3;

function cleanTiers(map: unknown): Record<string, Tier> {
  const out: Record<string, Tier> = {};
  if (map && typeof map === 'object') {
    for (const [id, tier] of Object.entries(map)) if (isTier(tier)) out[id] = tier;
  }
  return out;
}

/** The saved tier choices, or null if there have never been any. */
function readTierPrefs(): TierPrefs | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.tiers);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TierPrefs>;
    return { chosen: cleanTiers(parsed.chosen), unlocked: cleanTiers(parsed.unlocked) };
  } catch {
    return { chosen: {}, unlocked: {} };
  }
}

export function saveTierPrefs(prefs: TierPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.tiers, JSON.stringify(prefs));
  } catch {
    // Private mode / quota: the choice lasts for this session.
  }
}

/** On the first visit the unlocks are worked out from `records`, then saved. */
export function loadTierPrefs(records: RecordsMap): TierPrefs {
  const saved = readTierPrefs();
  if (saved) return saved;
  const prefs = tierPrefsFromRecords(records);
  saveTierPrefs(prefs);
  return prefs;
}

export function deleteSongTier(songId: string): void {
  const prefs = readTierPrefs();
  if (!prefs || (prefs.chosen[songId] === undefined && prefs.unlocked[songId] === undefined)) return;
  saveTierPrefs(forgetSongTier(prefs, songId));
}

// --- Menu scene -------------------------------------------------------------

/**
 * The next scene not yet played. Each run is dealt a different sky (see
 * sceneMood.ts), and the menu preview shows it BEFORE the run does.
 */
export function readSceneTake(): number {
  try {
    return Number(window.localStorage.getItem(STORAGE_KEYS.sceneTake)) || 0;
  } catch {
    return 0;
  }
}

export function saveSceneTake(take: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEYS.sceneTake, String(take));
  } catch {
    // Private mode: the scene still changes, it just is not remembered.
  }
}

// --- Shared library access --------------------------------------------------

function read(storage: () => Storage, key: string): string {
  try {
    return storage().getItem(key) ?? '';
  } catch {
    return '';
  }
}

function write(storage: () => Storage, key: string, value: string): void {
  try {
    if (value) storage().setItem(key, value);
    else storage().removeItem(key);
  } catch {
    // Private mode: the value just has to be typed again next time.
  }
}

export const getLibraryCode = () => read(() => localStorage, STORAGE_KEYS.libraryCode);
export const setLibraryCode = (code: string) =>
  write(() => localStorage, STORAGE_KEYS.libraryCode, code.trim());
export const getOwnerKey = () => read(() => sessionStorage, STORAGE_KEYS.ownerKey);
/** The owner key only lasts for this tab. */
export const setOwnerKey = (key: string) =>
  write(() => sessionStorage, STORAGE_KEYS.ownerKey, key.trim());
