import { useCallback } from 'react';
import type { PlayableSongBundle } from '../../model/bundle';
import type { DrillSpot } from '../../game/meta/practice';
import type { StemId } from '../../game/types';
import type { BundleDecode } from './useBundleDecode';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';

interface TransportOptions {
  refs: EngineRefs;
  library: LibraryStore;
  bundles: BundleDecode;
}

/** Connects the play, pause, leave and in-run controls to the session. */
export function useTransport({ refs, library, bundles }: TransportOptions) {
  const { session, bundleRef } = refs;
  const { allBundlesRef, selectionTickRef } = library;
  const { selectBundle, claimDecode, clearDecodeStatus, decode, setBundleLoading } = bundles;

  const pauseGame = useCallback(() => session.pause(), [session]);
  const resumeGame = useCallback(() => session.resume(), [session]);
  const togglePauseResume = useCallback(() => session.togglePause(), [session]);
  const restartGame = useCallback(() => session.restart(), [session]);
  const openSettings = useCallback(() => session.openSettings(), [session]);
  const closeSettings = useCallback(() => session.closeSettings(), [session]);
  const handleSwitchStem = useCallback((stem: StemId) => session.switchStem(stem), [session]);
  const handleToggleMute = useCallback(() => session.toggleMute(), [session]);
  const changeDrillSpeed = useCallback(
    (step: 1 | -1) => session.changeDrillSpeed(step),
    [session]
  );

  const goToMenu = useCallback(() => {
    claimDecode();
    clearDecodeStatus();
    session.toMenu(bundleRef.current);
  }, [bundleRef, claimDecode, clearDecodeStatus, session]);

  /** Launches the playable chart for `requested`, or a drill of one spot in it. */
  const playBundle = useCallback(
    async (requested: PlayableSongBundle, spot?: DrillSpot) => {
      // A saved track may have been re-charted since this button's bundle was captured.
      const bundle =
        allBundlesRef.current.find((b) => b.song.id === requested.song.id) ?? requested;
      const isStale = claimDecode();
      selectionTickRef.current += 1;
      selectBundle(bundle);
      await session.launch(bundle, {
        spot,
        decode: (audio, real) => {
          setBundleLoading(true);
          return decode(audio, real, isStale);
        },
      });
    },
    [allBundlesRef, claimDecode, decode, selectBundle, selectionTickRef, session, setBundleLoading]
  );

  return {
    pauseGame,
    resumeGame,
    togglePauseResume,
    restartGame,
    goToMenu,
    playBundle,
    openSettings,
    closeSettings,
    handleSwitchStem,
    handleToggleMute,
    changeDrillSpeed,
  };
}
