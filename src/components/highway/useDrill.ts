import { RefObject, useCallback, useRef } from 'react';
import { commitDrillCleared } from '../../audio/runRecords';
import { ScrollPrefs, scrollSpeedFor } from '../../audio/scrollPrefs';
import type { PlayableSongBundle } from '../../audio/stemSynth';
import { clearAllPressedLanes, createInitialState } from '../../game/engine';
import {
  DRILL_LEAD_SEC,
  DRILL_RATES,
  DRILL_START_RATE,
  DrillSpot,
  drillRange,
  drillSong,
  judgePass,
} from '../../game/meta/practice';
import type { RunScorer } from '../../game/scoring/scorer';
import type { EngineState, GamePhase } from '../../game/types';
import type { EngineRefs } from './useEngineRefs';
import type { ScreenState } from './useScreenState';

interface DrillOptions {
  refs: EngineRefs;
  screen: ScreenState;
  scrollPrefsRef: RefObject<ScrollPrefs>;
  inputOffsetRef: RefObject<number>;
  scorerRef: RefObject<RunScorer | null>;
  refreshRunUi: () => void;
  syncStemUi: () => void;
  syncBodyState: (phase: GamePhase) => void;
  reloadRecords: () => void;
}

/** Practice drill: one part of one section, looped slowed down until cleared. */
export function useDrill({
  refs,
  screen,
  scrollPrefsRef,
  inputOffsetRef,
  scorerRef,
  refreshRunUi,
  syncStemUi,
  syncBodyState,
  reloadRecords,
}: DrillOptions) {
  const { stateRef, audioRef, drillRef, countdownRef, activePointersRef, wakeRenderRef } = refs;
  const { setPhase, setCountdownDisplay, setDrillView } = screen;
  /** The game loop calls through this, so it always reaches the latest finishPass. */
  const finishPassRef = useRef<() => void>(() => {});

  /** Starts (or restarts) one loop of the drill on a fresh copy of the section. */
  const beginPass = useCallback(() => {
    const drill = drillRef.current;
    const audio = audioRef.current;
    if (!drill || !audio) return;
    const rate = drill.view.rate;
    const fresh = createInitialState(
      drill.song,
      stateRef.current.laneCount,
      scrollSpeedFor(scrollPrefsRef.current, drill.full.song)
    );
    const { stem } = drill;
    const startTime = drill.section.start - DRILL_LEAD_SEC * rate;
    drill.hits = 0;
    drill.misses = 0;
    drill.strays = 0;
    countdownRef.current = 0;
    activePointersRef.current.clear();
    scorerRef.current = null;
    stateRef.current = {
      ...fresh,
      phase: 'playing',
      activeStem: stem,
      muted: stateRef.current.muted,
      songTime: startTime,
      // The calibration is real time; the drill clock runs slower.
      inputOffsetSec: (inputOffsetRef.current / 1000) * rate,
    };
    audio.pause();
    audio.restart();
    audio.setRate(rate);
    audio.setFocusMix(true, stem);
    // Before 0:00 the game loop counts the lead-in and then starts the audio.
    if (startTime >= 0) audio.start(startTime);
    setCountdownDisplay(null);
    setPhase('playing');
    refreshRunUi();
    syncStemUi();
    syncBodyState('playing');
    wakeRenderRef.current();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, [
    activePointersRef,
    audioRef,
    countdownRef,
    drillRef,
    inputOffsetRef,
    refreshRunUi,
    scorerRef,
    scrollPrefsRef,
    setCountdownDisplay,
    setPhase,
    stateRef,
    syncBodyState,
    syncStemUi,
    wakeRenderRef,
  ]);

  /** Sets up a new drill on `chart` (from `bundle`) and starts its first pass. */
  const startDrill = useCallback(
    (bundle: PlayableSongBundle, chart: EngineState['song'], spot: DrillSpot) => {
      const { stem } = spot;
      const section = drillRange(chart, spot.section, stem);
      drillRef.current = {
        stem,
        section,
        full: bundle,
        chart,
        song: drillSong(chart, section, stem),
        hits: 0,
        misses: 0,
        strays: 0,
        view: {
          stem,
          label: section.label,
          rate: DRILL_START_RATE,
          pass: 1,
          last: null,
          done: false,
        },
      };
      setDrillView(drillRef.current.view);
      beginPass();
    },
    [beginPass, drillRef, setDrillView]
  );

  const finishPass = useCallback(() => {
    const drill = drillRef.current;
    if (!drill) return;
    const result = judgePass(drill.view.rate, drill.hits, drill.misses, drill.strays);
    drill.view = {
      ...drill.view,
      rate: result.rate,
      pass: drill.view.pass + 1,
      last: result,
      done: result.cleared,
    };
    setDrillView(drill.view);
    if (!result.cleared) {
      beginPass();
      return;
    }
    audioRef.current?.pause();
    activePointersRef.current.clear();
    stateRef.current = clearAllPressedLanes({ ...stateRef.current, phase: 'paused' });
    setPhase('paused');
    syncBodyState('paused');
    if (commitDrillCleared(drill.chart, drill)) reloadRecords();
  }, [
    activePointersRef,
    audioRef,
    beginPass,
    drillRef,
    reloadRecords,
    setDrillView,
    setPhase,
    stateRef,
    syncBodyState,
  ]);
  finishPassRef.current = finishPass;

  const changeDrillSpeed = useCallback(
    (step: 1 | -1) => {
      const drill = drillRef.current;
      if (!drill) return;
      const rate = DRILL_RATES[DRILL_RATES.indexOf(drill.view.rate) + step];
      if (rate === undefined) return;
      drill.view = { ...drill.view, rate, done: false };
      setDrillView(drill.view);
      beginPass();
    },
    [beginPass, drillRef, setDrillView]
  );

  const restartDrill = useCallback(() => {
    const drill = drillRef.current;
    if (!drill) return;
    drill.view = { ...drill.view, done: false };
    setDrillView(drill.view);
    beginPass();
  }, [beginPass, drillRef, setDrillView]);

  const endDrill = useCallback(() => {
    drillRef.current = null;
    setDrillView(null);
    audioRef.current?.setRate(1);
  }, [audioRef, drillRef, setDrillView]);

  return { finishPassRef, startDrill, changeDrillSpeed, restartDrill, endDrill };
}

export type DrillControls = ReturnType<typeof useDrill>;
