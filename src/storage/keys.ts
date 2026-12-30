/**
 * Every name the game saves under, and the format of per-song keys.
 *
 * These strings are data already on players' devices: changing one loses it.
 */
import type { Tier } from '../game/tiers';

export const STORAGE_KEYS = {
  /** IndexedDB database and its object store (saved tracks). */
  libraryDb: 'stemline-library-v1',
  trackStore: 'tracks',
  /** localStorage. */
  records: 'stemline-records-v1',
  bestMisses: 'stemline-best-misses-v1',
  prefs: 'stemline-prefs-v1',
  tiers: 'stemline-tiers-v1',
  scroll: 'stemline-scroll-v1',
  career: 'stemline-career-v1',
  sceneTake: 'stemline-scene-take',
  libraryCode: 'stemline-library-code',
  /** sessionStorage: the owner key only lasts for this tab. */
  ownerKey: 'stemline-owner-key',
} as const;

/** The tiers that save under their own key. Standard uses the bare song id. */
const SUFFIXED_TIERS = [2, 3] as const satisfies readonly Tier[];

/**
 * The key one tier of a song saves its bests under. Standard uses the song id,
 * so records made before tiers existed are exactly where they were.
 */
export function songKey(songId: string, tier?: Tier): string {
  return tier && tier > 1 ? `${songId}~t${tier}` : songId;
}

/** Every key a song may have saved something under. */
export function songKeys(songId: string): string[] {
  return [songId, ...SUFFIXED_TIERS.map((tier) => songKey(songId, tier))];
}

/** The song a key belongs to. */
export function songIdOf(key: string): string {
  const tier = SUFFIXED_TIERS.find((t) => key.endsWith(songKey('', t)));
  return tier ? key.slice(0, -songKey('', tier).length) : key;
}
