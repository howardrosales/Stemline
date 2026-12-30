import { useCallback, useEffect, useState } from 'react';
import { Career, localDay, withSetlist } from '../../game/meta/career';
import type { RecordsMap } from '../../game/meta/records';
import type { GamePhase } from '../../game/types';
import { loadCareer, saveCareer } from '../../storage/career';
import { loadBestMissesMap, loadRecords } from '../../storage/records';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import { ratingOf, setlistSongs } from './helpers';

/** Saved records, fewest misses and career, as React sees them. */
export function useProgress(refs: EngineRefs, library: LibraryStore, phase: GamePhase) {
  const { rendererRef, wakeRenderRef } = refs;
  const { allBundles, libraryReady } = library;

  const [records, setRecords] = useState<RecordsMap>(() => loadRecords());
  const [bestMissesMap, setBestMissesMap] = useState<Record<string, number>>(() =>
    loadBestMissesMap()
  );
  const [career, setCareer] = useState<Career>(() => loadCareer());

  // Today's goals, picked once the saved songs are known. Re-checked on each visit
  // to the menu, so a tab left open overnight gets the new day's list.
  useEffect(() => {
    if (!libraryReady || phase !== 'title') return;
    const current = loadCareer();
    const next = withSetlist(current, localDay(), setlistSongs(allBundles), ratingOf(records));
    if (next !== current) saveCareer(next);
    setCareer(next);
  }, [allBundles, libraryReady, phase, records]);

  /** A menu left open past midnight gets the new day's goals on the way in. */
  const refreshSetlist = () => {
    if (!libraryReady) return;
    const next = withSetlist(loadCareer(), localDay(), setlistSongs(allBundles), ratingOf(records));
    saveCareer(next);
    setCareer(next);
  };

  // New feats or mastery grow the highway as soon as the record is saved.
  useEffect(() => {
    rendererRef.current?.refreshRoadSong();
    wakeRenderRef.current();
  }, [records, rendererRef, wakeRenderRef]);

  const reloadRecords = useCallback(() => setRecords(loadRecords()), []);
  /** Records and fewest misses, after either was changed in storage. */
  const reloadBests = useCallback(() => {
    reloadRecords();
    setBestMissesMap(loadBestMissesMap());
  }, [reloadRecords]);

  return {
    records,
    reloadRecords,
    reloadBests,
    bestMissesMap,
    setBestMissesMap,
    career,
    setCareer,
    refreshSetlist,
  };
}

export type Progress = ReturnType<typeof useProgress>;
