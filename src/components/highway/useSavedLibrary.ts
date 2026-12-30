import { MouseEvent, useCallback, useEffect, useState } from 'react';
import { applyAudioCharts, measureSongBounds } from '../../audio/audioCharting';
import { CHARTER_VERSION, CHART_REVISION } from '../../game/charter/charterVersion';
import { chartSignature, deleteRecord, migrateRecordChart } from '../../audio/runRecords';
import { forgetSongSpeed } from '../../audio/scrollPrefs';
import { StemAudioEngine } from '../../audio/stemSynth';
import type { RealStemSongBundle } from '../../model/bundle';
import { forgetSongTier } from '../../audio/tierPrefs';
import {
  deleteBestMisses,
  deleteStoredTrack,
  loadBestMissesMap,
  loadStoredTracks,
  updateStoredSong,
} from '../../audio/trackLibraryStorage';
import { DEMO_SONGS } from '../../game/demoSongs';
import { normalizeDrumClasses } from '../../game/drumClasses';
import { BOUNDS_VERSION } from '../../game/songBounds';
import { makeTwoThumbPlayable } from '../../game/twoThumbs';
import type { BundleDecode } from './useBundleDecode';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';
import type { Progress } from './useProgress';
import type { SongSelection } from './useSongSelection';

interface SavedLibraryOptions {
  refs: EngineRefs;
  library: LibraryStore;
  progress: Progress;
  settings: PlayerSettings;
  bundles: BundleDecode;
  selection: SongSelection;
  savedLoaded: { resolve: () => void };
}

const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1000));

/** Looks after the tracks already saved: loading, re-charting and deleting them. */
export function useSavedLibrary({
  refs,
  library,
  progress,
  settings,
  bundles,
  selection,
  savedLoaded,
}: SavedLibraryOptions) {
  const { initialPrefs, initialBundle, stateRef, bundleRef } = refs;
  const { importedRef, setImportedBundles, setLibraryReady, selectionTickRef } = library;
  const { reloadRecords, setBestMissesMap } = progress;
  const { tierPrefsRef, scrollPrefsRef, commitTierPrefs, commitScrollPrefs } = settings;
  const { setBundleError } = bundles;
  const { selectAndPreviewBundle } = selection;

  const replaceImported = useCallback(
    (id: string, replace: (bundle: RealStemSongBundle) => RealStemSongBundle) => {
      const next = importedRef.current.map((b) => (b.song.id === id ? replace(b) : b));
      importedRef.current = next;
      setImportedBundles(next);
    },
    [importedRef, setImportedBundles]
  );

  /** Old best scores belong to the old chart. */
  const forgetBests = useCallback((id: string) => {
    deleteBestMisses(id);
    deleteRecord(id);
  }, []);

  // Re-chart tracks saved before the audio-driven engines, one at a time in the background.
  const upgradeSavedCharts = useCallback(
    async (stored: RealStemSongBundle[], cancelled: () => boolean) => {
      for (const bundle of stored) {
        if (cancelled()) return;
        const stale = bundle.song.charterVersion !== CHARTER_VERSION;
        // Charted already, but from before lead-in noise and silent tails were measured.
        const unmeasured = bundle.song.bounds?.v !== BOUNDS_VERSION;
        if (!stale && !unmeasured) continue;
        // Decoding and charting would cause frame drops mid-song, so wait for a break.
        while (stateRef.current.phase === 'playing' && !cancelled()) {
          await nextSecond();
        }
        if (cancelled()) return;
        const song = stale
          ? await applyAudioCharts(
              bundle.song,
              bundle.audioBuffers,
              bundle.analysis ? normalizeDrumClasses(bundle.analysis).events : {},
              stateRef.current.laneCount,
              bundle.backingAudio
            )
          : await measureSongBounds(bundle.song, bundle.audioBuffers, bundle.backingAudio);
        if (cancelled()) return;
        if (song === bundle.song) continue;
        replaceImported(song.id, (b) => ({ ...b, song }));
        if (stale) {
          forgetBests(song.id);
        } else {
          // Only noise was removed: it is the same song, so the bests stay.
          migrateRecordChart(song.id, chartSignature(bundle.song), chartSignature(song));
        }
        reloadRecords();
        setBestMissesMap(loadBestMissesMap());
        await updateStoredSong(song);
      }
    },
    [forgetBests, reloadRecords, replaceImported, setBestMissesMap, stateRef]
  );

  const [rechartingId, setRechartingId] = useState<string | null>(null);
  /** Player asked for this saved song to be charted with the latest engines. */
  const handleRechart = useCallback(
    async (songId: string) => {
      const bundle = importedRef.current.find((b) => b.song.id === songId);
      if (!bundle?.analysis) return;
      setRechartingId(songId);
      try {
        const analysis = normalizeDrumClasses(bundle.analysis);
        const song = await applyAudioCharts(
          {
            ...bundle.song,
            bpm: analysis.bpm,
            downbeats: analysis.downbeats,
            sections: analysis.sections ?? bundle.song.sections,
            chartRevision: undefined,
          },
          bundle.audioBuffers,
          analysis.events,
          bundle.song.nativeLaneCount ?? stateRef.current.laneCount,
          bundle.backingAudio
        );
        // Charting failed: the old chart and its bests stay.
        if (song.chartRevision !== CHART_REVISION) return;
        while (stateRef.current.phase === 'playing') {
          await nextSecond();
        }
        // Deleted in the meantime.
        if (!importedRef.current.some((b) => b.song.id === songId)) return;
        const updated = { ...bundle, song };
        replaceImported(songId, () => updated);
        forgetBests(songId);
        reloadRecords();
        setBestMissesMap(loadBestMissesMap());
        await updateStoredSong(song);
        if (stateRef.current.phase === 'title' && bundleRef.current.song.id === songId) {
          void selectAndPreviewBundle(updated, false);
        }
      } finally {
        setRechartingId(null);
      }
    },
    [
      bundleRef,
      forgetBests,
      importedRef,
      reloadRecords,
      replaceImported,
      selectAndPreviewBundle,
      setBestMissesMap,
      stateRef,
    ]
  );

  const handleDeleteTrack = useCallback(
    async (e: MouseEvent, targetId: string) => {
      e.stopPropagation();
      setBundleError(null);
      selectionTickRef.current += 1;

      const remainingImported = importedRef.current.filter((b) => b.song.id !== targetId);
      importedRef.current = remainingImported;
      setImportedBundles(remainingImported);

      try {
        await deleteStoredTrack(targetId);
      } catch {
        // Non-fatal if browser storage refused deletion
      }
      StemAudioEngine.evictTrack(targetId);
      forgetBests(targetId);
      commitTierPrefs(forgetSongTier(tierPrefsRef.current, targetId));
      commitScrollPrefs(forgetSongSpeed(scrollPrefsRef.current, targetId));
      reloadRecords();
      setBestMissesMap((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, targetId)) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });

      if (bundleRef.current.song.id === targetId) {
        const fallback = remainingImported[0] ?? DEMO_SONGS[0];
        await selectAndPreviewBundle(fallback, true);
      }
    },
    [
      bundleRef,
      commitScrollPrefs,
      commitTierPrefs,
      forgetBests,
      importedRef,
      reloadRecords,
      scrollPrefsRef,
      selectAndPreviewBundle,
      selectionTickRef,
      setBestMissesMap,
      setBundleError,
      setImportedBundles,
      tierPrefsRef,
    ]
  );

  // Load persisted user tracks from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void loadStoredTracks()
      .then((saved) => {
        if (cancelled) return;
        // Charts saved by earlier versions get the two-thumb rule as they load.
        const stored = saved.map((b) => ({ ...b, song: makeTwoThumbPlayable(b.song) }));
        // Keeps a track added before a very slow load came back.
        const early = importedRef.current.filter(
          (b) => !stored.some((s) => s.song.id === b.song.id)
        );
        importedRef.current = [...early, ...stored];
        setImportedBundles(importedRef.current);
        setLibraryReady(true);
        savedLoaded.resolve();
        upgradeSavedCharts(stored, () => cancelled).catch(() => {});

        const lastId = initialPrefs.lastSongId;
        // Skip if the player already picked something while the library was loading.
        if (lastId && stateRef.current.phase === 'title' && bundleRef.current === initialBundle) {
          const matched = stored.find((b) => b.song.id === lastId);
          if (matched) {
            void selectAndPreviewBundle(matched, false);
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLibraryReady(true);
        savedLoaded.resolve();
      });

    return () => {
      cancelled = true;
    };
  }, [
    bundleRef,
    importedRef,
    initialBundle,
    initialPrefs.lastSongId,
    savedLoaded,
    selectAndPreviewBundle,
    setImportedBundles,
    setLibraryReady,
    stateRef,
    upgradeSavedCharts,
  ]);

  return { rechartingId, handleRechart, handleDeleteTrack };
}
