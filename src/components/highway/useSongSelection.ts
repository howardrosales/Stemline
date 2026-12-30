import { MouseEvent, useCallback } from 'react';
import { scrollSpeedFor } from '../../game/meta/scrollSpeed';
import type { PlayableSongBundle } from '../../model/bundle';
import { chooseTier } from '../../game/meta/tierPrefs';
import { createInitialState } from '../../game/engine';
import type { GamePhase } from '../../game/types';
import type { Tier } from '../../game/tiers';
import type { BundleDecode } from './useBundleDecode';
import type { DrillControls } from './useDrill';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';
import type { RunScoring } from './useRunScoring';
import type { ScreenState } from './useScreenState';
import { hasAudioToDecode } from './helpers';

interface SongSelectionOptions {
  refs: EngineRefs;
  screen: ScreenState;
  library: LibraryStore;
  settings: PlayerSettings;
  bundles: BundleDecode;
  scoring: RunScoring;
  drill: DrillControls;
  syncStemUi: () => void;
  syncBodyState: (phase: GamePhase) => void;
}

/** The song menu's side of the game: choosing a song and previewing it. */
export function useSongSelection({
  refs,
  screen,
  library,
  settings,
  bundles,
  scoring,
  drill,
  syncStemUi,
  syncBodyState,
}: SongSelectionOptions) {
  const { stateRef, bundleRef, audioRef, countdownRef, activePointersRef, wakeRenderRef } = refs;
  const { previewPausedRef, setPreviewPaused, setMuted } = screen;
  const { setFinale, setRunResult, setSummaryBest, setCountdownDisplay } = screen;
  const { selectionTickRef } = library;
  const { arranged, commitTierPrefs, tierPrefsRef, scrollPrefsRef, setScrollSpeed } = settings;
  const { selectBundle, claimDecode, clearDecodeStatus, decode, debouncePreview } = bundles;
  const { scorerRef, refreshRunUi, dealFreshScene } = scoring;
  const { endDrill } = drill;

  /** A new engine state for `bundle` with the player's tier, speed, lanes and mute. */
  const freshState = useCallback(
    (bundle: PlayableSongBundle) => {
      const next = createInitialState(
        arranged(bundle),
        stateRef.current.laneCount,
        scrollSpeedFor(scrollPrefsRef.current, bundle.song)
      );
      next.muted = stateRef.current.muted;
      return next;
    },
    [arranged, scrollPrefsRef, stateRef]
  );

  /** Puts `bundle` on the highway behind the menu, ready from the top. */
  const showOnMenu = useCallback(
    (bundle: PlayableSongBundle) => {
      const next = freshState(bundle);
      stateRef.current = next;
      dealFreshScene();
      setScrollSpeed(next.scrollSpeed);
      scorerRef.current = null;
      refreshRunUi();
      setFinale(false);
      setRunResult(null);
      setSummaryBest(null);
      setCountdownDisplay(null);
      syncStemUi();
      syncBodyState('title');
      wakeRenderRef.current();
      return next;
    },
    [
      dealFreshScene,
      freshState,
      refreshRunUi,
      scorerRef,
      setCountdownDisplay,
      setFinale,
      setRunResult,
      setScrollSpeed,
      setSummaryBest,
      stateRef,
      syncBodyState,
      syncStemUi,
      wakeRenderRef,
    ]
  );

  const selectAndPreviewBundle = useCallback(
    async (bundle: PlayableSongBundle, fromGesture = true) => {
      const isStale = claimDecode();
      countdownRef.current = 0;
      endDrill();
      previewPausedRef.current = false;
      setPreviewPaused(false);
      selectBundle(bundle);
      clearDecodeStatus();
      activePointersRef.current.clear();

      const next = showOnMenu(bundle);

      const audio = audioRef.current;
      if (!audio) return;

      audio.pause();
      audio.load(bundle);
      audio.setFocusMix(false, next.activeStem);
      if (fromGesture) {
        audio.unlockFromGesture();
      }

      const startPreview = () => {
        if (stateRef.current.phase === 'title' && !previewPausedRef.current) {
          audio.start(0);
        }
      };

      if (!hasAudioToDecode(bundle) || audio.isBundleReady(bundle)) {
        startPreview();
        return;
      }

      // Debounce the heavy audio stem decode so rapidly navigating tracks remains instant and lightweight
      debouncePreview(async () => {
        if (isStale()) return;
        if (await decode(audio, bundle, isStale)) startPreview();
      });
    },
    [
      activePointersRef,
      audioRef,
      claimDecode,
      clearDecodeStatus,
      countdownRef,
      debouncePreview,
      decode,
      endDrill,
      previewPausedRef,
      selectBundle,
      setPreviewPaused,
      showOnMenu,
      stateRef,
    ]
  );

  const handlePreviewIconClick = useCallback(
    (e: MouseEvent, bundle: PlayableSongBundle) => {
      e.stopPropagation();
      selectionTickRef.current += 1;
      const audio = audioRef.current;
      if (bundleRef.current.song.id !== bundle.song.id) {
        void selectAndPreviewBundle(bundle, true);
        return;
      }

      if (!previewPausedRef.current && !stateRef.current.muted) {
        previewPausedRef.current = true;
        setPreviewPaused(true);
        audio?.pause();
      } else {
        previewPausedRef.current = false;
        setPreviewPaused(false);
        if (stateRef.current.muted) {
          stateRef.current = { ...stateRef.current, muted: false };
          setMuted(false);
          audio?.setMuted(false);
        }
        if (audio) {
          audio.unlockFromGesture();
          audio.pause();
          audio.restart();
          audio.start(0);
        }
      }
    },
    [
      audioRef,
      bundleRef,
      previewPausedRef,
      selectAndPreviewBundle,
      selectionTickRef,
      setMuted,
      setPreviewPaused,
      stateRef,
    ]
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
      const s = stateRef.current;
      if (s.phase !== 'title' || bundleRef.current.song.id !== bundle.song.id) return;
      // Only the chart changes: the audio preview carries on.
      const next = createInitialState(arranged(bundle), s.laneCount, s.scrollSpeed);
      stateRef.current = { ...next, muted: s.muted };
      syncStemUi();
      wakeRenderRef.current();
    },
    [arranged, bundleRef, commitTierPrefs, stateRef, syncStemUi, tierPrefsRef, wakeRenderRef]
  );

  return {
    freshState,
    showOnMenu,
    selectAndPreviewBundle,
    handlePreviewIconClick,
    handleRowSelectClick,
    handleChooseTier,
  };
}

export type SongSelection = ReturnType<typeof useSongSelection>;
