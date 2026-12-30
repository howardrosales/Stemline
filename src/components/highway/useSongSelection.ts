import { MouseEvent, useCallback } from 'react';
import type { PlayableSongBundle, RealStemSongBundle } from '../../model/bundle';
import { chooseTier } from '../../game/meta/tierPrefs';
import type { Tier } from '../../game/tiers';
import type { BundleDecode } from './useBundleDecode';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';

interface SongSelectionOptions {
  refs: EngineRefs;
  library: LibraryStore;
  settings: PlayerSettings;
  bundles: BundleDecode;
}

/** The song menu's side of the game: choosing a song and previewing it. */
export function useSongSelection({ refs, library, settings, bundles }: SongSelectionOptions) {
  const { session, bundleRef } = refs;
  const { selectionTickRef } = library;
  const { arranged, commitTierPrefs, tierPrefsRef } = settings;
  const { selectBundle, claimDecode, clearDecodeStatus, decode, debouncePreview } = bundles;

  const selectAndPreviewBundle = useCallback(
    async (bundle: PlayableSongBundle, fromGesture = true) => {
      // Choosing a song is the menu's business; never pull a run out from under the player.
      if (session.state.phase !== 'title') return;
      const isStale = claimDecode();
      selectBundle(bundle);
      clearDecodeStatus();

      const preview = session.select(bundle, fromGesture);
      if (!preview) return;
      if (preview.ready) {
        session.startPreview();
        return;
      }

      // Debounce the heavy audio stem decode so rapidly navigating tracks remains instant and lightweight
      debouncePreview(async () => {
        if (isStale()) return;
        // Only a bundle with real audio is ever not ready.
        if (await decode(preview.audio, bundle as RealStemSongBundle, isStale)) {
          session.startPreview();
        }
      });
    },
    [claimDecode, clearDecodeStatus, debouncePreview, decode, selectBundle, session]
  );

  const handlePreviewIconClick = useCallback(
    (e: MouseEvent, bundle: PlayableSongBundle) => {
      e.stopPropagation();
      selectionTickRef.current += 1;
      if (bundleRef.current.song.id !== bundle.song.id) {
        void selectAndPreviewBundle(bundle, true);
        return;
      }
      session.togglePreview();
    },
    [bundleRef, selectAndPreviewBundle, selectionTickRef, session]
  );

  const handleRowSelectClick = useCallback(
    (bundle: PlayableSongBundle) => {
      selectionTickRef.current += 1;
      if (bundleRef.current.song.id === bundle.song.id) {
        return;
      }
      void selectAndPreviewBundle(bundle, true);
    },
    [bundleRef, selectAndPreviewBundle, selectionTickRef]
  );

  /** The player picked a tier. On the menu the preview highway shows it at once. */
  const handleChooseTier = useCallback(
    (bundle: PlayableSongBundle, tier: Tier) => {
      commitTierPrefs(chooseTier(tierPrefsRef.current, bundle.song.id, tier));
      if (bundleRef.current.song.id === bundle.song.id) session.showChart(arranged(bundle));
    },
    [arranged, bundleRef, commitTierPrefs, session, tierPrefsRef]
  );

  return {
    selectAndPreviewBundle,
    handlePreviewIconClick,
    handleRowSelectClick,
    handleChooseTier,
  };
}

export type SongSelection = ReturnType<typeof useSongSelection>;
