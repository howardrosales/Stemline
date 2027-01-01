import { MouseEvent, useCallback } from 'react';
import type { PlayableSongBundle, RealStemSongBundle } from '../../model/bundle';
import type { BundleDecode } from './useBundleDecode';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';

interface SongSelectionOptions {
  refs: EngineRefs;
  library: LibraryStore;
  bundles: BundleDecode;
}

/** The song menu's side of the game: choosing a song and previewing it. */
export function useSongSelection({ refs, library, bundles }: SongSelectionOptions) {
  const { session, bundleRef } = refs;
  const { selectionTickRef } = library;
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

  return {
    selectAndPreviewBundle,
    handlePreviewIconClick,
    handleRowSelectClick,
  };
}

export type SongSelection = ReturnType<typeof useSongSelection>;
