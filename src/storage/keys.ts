/**
 * Every name the game saves under, and the format of per-song keys.
 *
 * These strings are data already on players' devices: changing one loses it.
 */
export const STORAGE_KEYS = {
  /** IndexedDB database and its object store (saved tracks). */
  libraryDb: 'stemline-library-v1',
  trackStore: 'tracks',
  /** localStorage. */
  records: 'stemline-records-v1',
  bestMisses: 'stemline-best-misses-v1',
  prefs: 'stemline-prefs-v1',
  scroll: 'stemline-scroll-v1',
  career: 'stemline-career-v1',
  /** Retired (the stage no longer changes per run); kept so the name is not reused. */
  sceneTake: 'stemline-scene-take',
  libraryCode: 'stemline-library-code',
  /** sessionStorage: the owner key only lasts for this tab. */
  ownerKey: 'stemline-owner-key',
} as const;

/** The key a song saves its bests under. */
export function songKey(songId: string): string {
  return songId;
}

/** The song a key belongs to. */
export function songIdOf(key: string): string {
  return key;
}
