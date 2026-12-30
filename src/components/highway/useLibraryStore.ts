import { useMemo, useRef, useState } from 'react';
import type { PlayableSongBundle, RealStemSongBundle } from '../../audio/stemSynth';
import { DEMO_SONGS } from '../../game/demoSongs';

/** The songs on hand: saved imports followed by the built-in demos. */
export function useLibraryStore() {
  const [importedBundles, setImportedBundles] = useState<RealStemSongBundle[]>([]);
  const [libraryReady, setLibraryReady] = useState<boolean>(false);
  const importedRef = useRef<RealStemSongBundle[]>([]);
  importedRef.current = importedBundles;

  // Saved user tracks come first so uploaded music is immediately at hand
  const allBundles = useMemo<PlayableSongBundle[]>(
    () => [...importedBundles, ...DEMO_SONGS],
    [importedBundles]
  );
  const allBundlesRef = useRef<PlayableSongBundle[]>(allBundles);
  allBundlesRef.current = allBundles;

  /** Counts the player's own picks, so a finished import never overrides one. */
  const selectionTickRef = useRef<number>(0);

  return {
    importedBundles,
    setImportedBundles,
    importedRef,
    libraryReady,
    setLibraryReady,
    allBundles,
    allBundlesRef,
    selectionTickRef,
  };
}

export type LibraryStore = ReturnType<typeof useLibraryStore>;
