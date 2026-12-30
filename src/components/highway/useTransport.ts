import { useCallback, useRef } from 'react';
import {
  COUNTDOWN_SECONDS,
  clearAllPressedLanes,
  hasVisibleNotesForCountdown,
  resetSongRuntime,
  switchStem as applySwitchStem,
} from '../../game/engine';
import type { PlayableSongBundle } from '../../audio/stemSynth';
import type { DrillSpot } from '../../game/meta/practice';
import type { EngineFeedbackEvent, GamePhase, StemId } from '../../game/types';
import type { BundleDecode } from './useBundleDecode';
import type { DrillControls } from './useDrill';
import type { EngineRefs } from './useEngineRefs';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';
import type { RunScoring } from './useRunScoring';
import type { ScreenState } from './useScreenState';
import type { SongSelection } from './useSongSelection';
import { hasAudioToDecode, planStart } from './helpers';

interface TransportOptions {
  refs: EngineRefs;
  screen: ScreenState;
  library: LibraryStore;
  settings: PlayerSettings;
  bundles: BundleDecode;
  scoring: RunScoring;
  drill: DrillControls;
  selection: SongSelection;
  applyFeedbackEffects: (events: EngineFeedbackEvent[], flushNow?: boolean) => void;
  syncStemUi: () => void;
  syncBodyState: (phase: GamePhase) => void;
}

const blurFocused = () => (document.activeElement as HTMLElement | null)?.blur?.();

/** Play, pause, restart, leave, and the in-run controls. */
export function useTransport({
  refs,
  screen,
  library,
  settings,
  bundles,
  scoring,
  drill,
  selection,
  applyFeedbackEffects,
  syncStemUi,
  syncBodyState,
}: TransportOptions) {
  const { stateRef, bundleRef, audioRef, rendererRef, drillRef } = refs;
  const { countdownRef, activePointersRef, wakeRenderRef } = refs;
  const { setPhase, setMuted, setSettingsOpen, setCountdownDisplay, setPreviewPaused } = screen;
  const { previewPausedRef, setRunResult, setSummaryBest, setFinale } = screen;
  const { allBundlesRef, selectionTickRef } = library;
  const { arranged, speedAt, setScrollSpeed } = settings;
  const { selectBundle, cancelPreviewDecode, claimDecode, clearDecodeStatus } = bundles;
  const { decode, setBundleLoading } = bundles;
  const { startRun } = scoring;
  const { startDrill, restartDrill, endDrill } = drill;
  const { freshState, showOnMenu } = selection;

  const resumeAfterSettingsRef = useRef<boolean>(false);

  /** Holds the chart and audio for a 3-2-1. */
  const holdForCountdown = useCallback(() => {
    countdownRef.current = COUNTDOWN_SECONDS;
    setCountdownDisplay(COUNTDOWN_SECONDS);
    audioRef.current?.ensureContext();
  }, [audioRef, countdownRef, setCountdownDisplay]);

  const pauseGame = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== 'playing') return;
    countdownRef.current = 0;
    audioRef.current?.pause();
    const cleared = clearAllPressedLanes({ ...s, phase: 'paused' });
    activePointersRef.current.clear();
    stateRef.current = cleared;
    setCountdownDisplay(null);
    setPhase('paused');
    syncBodyState('paused');
    wakeRenderRef.current();
  }, [
    activePointersRef,
    audioRef,
    countdownRef,
    setCountdownDisplay,
    setPhase,
    stateRef,
    syncBodyState,
    wakeRenderRef,
  ]);

  const resumeGame = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== 'paused') return;
    stateRef.current = { ...s, phase: 'playing' };
    setPhase('playing');
    if (s.songTime < 0) {
      // Paused before the music began.
      holdForCountdown();
    } else {
      const geom = rendererRef.current?.getGeometry();
      const needsResumeCd = hasVisibleNotesForCountdown(
        s.song,
        s.activeStem,
        s.songTime,
        speedAt(s, s.songTime),
        s.stems[s.activeStem].noteStatus,
        geom?.perspectiveRatio,
        geom?.lookaheadScale
      );
      if (needsResumeCd) {
        holdForCountdown();
      } else {
        countdownRef.current = 0;
        setCountdownDisplay(null);
        audioRef.current?.start(s.songTime);
      }
    }
    syncBodyState('playing');
    wakeRenderRef.current();
    blurFocused();
  }, [
    audioRef,
    countdownRef,
    holdForCountdown,
    rendererRef,
    setCountdownDisplay,
    setPhase,
    speedAt,
    stateRef,
    syncBodyState,
    wakeRenderRef,
  ]);

  const togglePauseResume = useCallback(() => {
    const s = stateRef.current;
    if (s.phase === 'playing') {
      pauseGame();
    } else if (s.phase === 'paused') {
      resumeGame();
    }
  }, [pauseGame, resumeGame, stateRef]);

  /** Starts a run from the top on the chart already in `stateRef`. */
  const launchRun = useCallback(() => {
    const base = stateRef.current;
    const { useCountdown, startTime } = planStart(
      base,
      speedAt(base, 0),
      rendererRef.current?.getGeometry()
    );
    countdownRef.current = useCountdown ? COUNTDOWN_SECONDS : 0;
    stateRef.current = { ...base, phase: 'playing', songTime: startTime };
    startRun();
    setRunResult(null);
    setSummaryBest(null);
    setPhase('playing');
    setCountdownDisplay(useCountdown ? COUNTDOWN_SECONDS : null);
    const audio = audioRef.current;
    if (useCountdown) audio?.ensureContext();
    audio?.setFocusMix(true, base.activeStem);
    if (!useCountdown) audio?.start(0);
    syncStemUi();
    syncBodyState('playing');
    wakeRenderRef.current();
    blurFocused();
  }, [
    audioRef,
    countdownRef,
    rendererRef,
    setCountdownDisplay,
    setPhase,
    setRunResult,
    setSummaryBest,
    speedAt,
    startRun,
    stateRef,
    syncBodyState,
    syncStemUi,
    wakeRenderRef,
  ]);

  const restartGame = useCallback(() => {
    if (drillRef.current) {
      restartDrill();
      return;
    }
    countdownRef.current = 0;
    audioRef.current?.restart();
    stateRef.current = resetSongRuntime(stateRef.current);
    activePointersRef.current.clear();
    setSettingsOpen(false);
    resumeAfterSettingsRef.current = false;
    launchRun();
  }, [
    activePointersRef,
    audioRef,
    countdownRef,
    drillRef,
    launchRun,
    restartDrill,
    setSettingsOpen,
    stateRef,
  ]);

  const goToMenu = useCallback(() => {
    claimDecode();
    countdownRef.current = 0;
    endDrill();
    previewPausedRef.current = false;
    setPreviewPaused(false);
    activePointersRef.current.clear();
    setSettingsOpen(false);
    resumeAfterSettingsRef.current = false;
    clearDecodeStatus();
    setPhase('title');
    const next = showOnMenu(bundleRef.current);

    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.restart();
      audio.setFocusMix(false, next.activeStem);
      audio.start(0);
    }
  }, [
    activePointersRef,
    audioRef,
    bundleRef,
    claimDecode,
    clearDecodeStatus,
    countdownRef,
    endDrill,
    previewPausedRef,
    setPhase,
    setPreviewPaused,
    setSettingsOpen,
    showOnMenu,
  ]);

  /**
   * Launches the playable chart for `bundle`. Reuses already-decoded menu preview
   * buffers when available so hitting Play is instantaneous.
   */
  const playBundle = useCallback(
    async (requested: PlayableSongBundle, request?: DrillSpot) => {
      // A saved track may have been re-charted since this button's bundle was captured.
      const bundle =
        allBundlesRef.current.find((b) => b.song.id === requested.song.id) ?? requested;
      const isStale = claimDecode();
      countdownRef.current = 0;
      endDrill();
      selectionTickRef.current += 1;
      selectBundle(bundle);
      setSettingsOpen(false);
      resumeAfterSettingsRef.current = false;
      activePointersRef.current.clear();

      const audio = audioRef.current;
      const alreadyReady = audio?.isBundleReady(bundle) ?? false;

      const base = freshState(bundle);
      setScrollSpeed(base.scrollSpeed);

      if (audio) {
        // Always load: Play can be pressed on a song that was never previewed, while
        // the engine still holds whichever song was previewed last.
        audio.pause();
        audio.load(bundle);
        audio.unlockFromGesture();

        if (!alreadyReady && hasAudioToDecode(bundle)) {
          stateRef.current = base;
          setCountdownDisplay(null);
          syncStemUi();
          setBundleLoading(true);
          if (!(await decode(audio, bundle, isStale))) return;
        }
      }

      previewPausedRef.current = false;
      setPreviewPaused(false);
      stateRef.current = base;

      if (request) {
        setRunResult(null);
        setSummaryBest(null);
        setFinale(false);
        startDrill(bundle, arranged(bundle), request);
        return;
      }

      // Returning to the tab mid-decode can restart the preview; silence it first.
      audio?.pause();
      launchRun();
    },
    [
      activePointersRef,
      allBundlesRef,
      arranged,
      audioRef,
      claimDecode,
      countdownRef,
      decode,
      endDrill,
      freshState,
      launchRun,
      previewPausedRef,
      selectBundle,
      selectionTickRef,
      setBundleLoading,
      setCountdownDisplay,
      setFinale,
      setPreviewPaused,
      setRunResult,
      setScrollSpeed,
      setSettingsOpen,
      setSummaryBest,
      startDrill,
      stateRef,
      syncStemUi,
    ]
  );

  const openSettings = useCallback(() => {
    const wasPlaying = stateRef.current.phase === 'playing';
    resumeAfterSettingsRef.current = wasPlaying;
    if (wasPlaying) {
      pauseGame();
    }
    setSettingsOpen(true);
  }, [pauseGame, setSettingsOpen, stateRef]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    const resume = resumeAfterSettingsRef.current && stateRef.current.phase === 'paused';
    resumeAfterSettingsRef.current = false;
    if (resume) resumeGame();
  }, [resumeGame, setSettingsOpen, stateRef]);

  const handleSwitchStem = useCallback(
    (stem: StemId) => {
      const { state: next, events } = applySwitchStem(stateRef.current, stem);
      if (next === stateRef.current && events.length === 0) return;
      stateRef.current = next;
      applyFeedbackEffects(events, true);
      syncStemUi();
      wakeRenderRef.current();
    },
    [applyFeedbackEffects, stateRef, syncStemUi, wakeRenderRef]
  );

  const handleToggleMute = useCallback(() => {
    const nextMuted = !stateRef.current.muted;
    stateRef.current = { ...stateRef.current, muted: nextMuted };
    setMuted(nextMuted);
    audioRef.current?.setMuted(nextMuted);
  }, [audioRef, setMuted, stateRef]);

  return {
    cancelPreviewDecode,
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
  };
}

export type Transport = ReturnType<typeof useTransport>;
