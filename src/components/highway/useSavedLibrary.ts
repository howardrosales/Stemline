import { MouseEvent, useCallback, useEffect, useState } from 'react';
import { applyAudioCharts, measureSongBounds } from '../../audio/audioCharting';
import { CHARTER_VERSION, CHART_REVISION } from '../../game/charter/charterVersion';
import type { RealStemSongBundle } from '../../model/bundle';
import { DEMO_SONGS } from '../../game/demoSongs';
import { normalizeDrumClasses } from '../../game/drumClasses';
import { BOUNDS_VERSION } from '../../game/songBounds';
import { makeTwoThumbPlayable } from '../../game/twoThumbs';
import { forgetBests, forgetSong } from '../../storage/forget';
import { migrateRecords } from '../../storage/records';
import { loadStoredTracks, updateStoredSong } from '../../storage/tracks';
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
  const { initialPrefs, initialBundle, session, bundleRef } = refs;
  const { importedRef, setImportedBundles, setLibraryReady, selectionTickRef } = library;
  const { reloadBests } = progress;
  const { dropSongChoices } = settings;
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

  // Re-chart tracks saved before the audio-driven engines, one at a time in the background.
  const upgradeSavedCharts = useCallback(
    async (stored: RealStemSongBundle[], cancelled: () => boolean) => {
      for (const queued of stored) {
        if (cancelled()) return;
        const { id } = queued.song;
        // Read afresh: it may have been deleted or re-charted since it was loaded.
        const current = () => importedRef.current.find((b) => b.song.id === id);
        const outdated = (s: RealStemSongBundle['song']) =>
          s.charterVersion !== CHARTER_VERSION ||
          // Charted already, but from before lead-in noise and silent tails were measured.
          s.bounds?.v !== BOUNDS_VERSION;
        if (!outdated(queued.song)) continue;
        // Decoding and charting would cause frame drops mid-song, so wait for a break.
        while (session.state.phase === 'playing' && !cancelled()) {
          await nextSecond();
        }
        if (cancelled()) return;
        const bundle = current();
        if (!bundle || !outdated(bundle.song)) continue;
        const stale = bundle.song.charterVersion !== CHARTER_VERSION;
        const song = stale
          ? await applyAudioCharts(
              bundle.song,
              bundle.audioBuffers,
              bundle.analysis ? normalizeDrumClasses(bundle.analysis).events : {},
              session.state.laneCount,
              bundle.backingTracks,
              bundle.analysis
            )
          : await measureSongBounds(
              bundle.song,
              bundle.audioBuffers,
              bundle.backingTracks,
              bundle.analysis?.heardSilence
            );
        if (cancelled()) return;
        // Unchanged, or deleted or re-charted while this was working.
        if (song === bundle.song || current() !== bundle) continue;
        replaceImported(id, (b) => ({ ...b, song }));
        if (stale) {
          forgetBests(id);
        } else {
          // Only noise was removed: it is the same song, so the bests stay.
          migrateRecords(bundle, { ...bundle, song });
        }
        reloadBests();
        await updateStoredSong(song);
      }
    },
    [importedRef, reloadBests, replaceImported, session]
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
            sections: analysis.sections ?? bundle.song.sections,
            chartRevision: undefined,
          },
          bundle.audioBuffers,
          analysis.events,
          bundle.song.nativeLaneCount ?? session.state.laneCount,
          bundle.backingTracks,
          analysis
        );
        // Charting failed: the old chart and its bests stay.
        if (song.chartRevision !== CHART_REVISION) return;
        while (session.state.phase === 'playing') {
          await nextSecond();
        }
        // Deleted in the meantime.
        if (!importedRef.current.some((b) => b.song.id === songId)) return;
        const updated = { ...bundle, song };
        replaceImported(songId, () => updated);
        forgetBests(songId);
        reloadBests();
        await updateStoredSong(song);
        if (session.state.phase === 'title' && bundleRef.current.song.id === songId) {
          void selectAndPreviewBundle(updated, false);
        }
      } finally {
        setRechartingId(null);
      }
    },
    [bundleRef, importedRef, reloadBests, replaceImported, selectAndPreviewBundle, session]
  );

  const handleDeleteTrack = useCallback(
    async (e: MouseEvent, targetId: string) => {
      e.stopPropagation();
      setBundleError(null);
      selectionTickRef.current += 1;

      const remainingImported = importedRef.current.filter((b) => b.song.id !== targetId);
      importedRef.current = remainingImported;
      setImportedBundles(remainingImported);

      const deleted = forgetSong(targetId);
      dropSongChoices(targetId);
      reloadBests();
      await deleted;

      if (bundleRef.current.song.id === targetId) {
        const fallback = remainingImported[0] ?? DEMO_SONGS[0];
        await selectAndPreviewBundle(fallback, true);
      }
    },
    [
      bundleRef,
      dropSongChoices,
      importedRef,
      reloadBests,
      selectAndPreviewBundle,
      selectionTickRef,
      setBundleError,
      setImportedBundles,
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
        if (lastId && session.state.phase === 'title' && bundleRef.current === initialBundle) {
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
    session,
    upgradeSavedCharts,
  ]);

  return { rechartingId, handleRechart, handleDeleteTrack };
}
