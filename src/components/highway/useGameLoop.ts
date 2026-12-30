import { RefObject, useEffect } from 'react';
import { heardSongTime } from '../../audio/outputLatency';
import { recordFor } from '../../game/meta/records';
import { loadRecords } from '../../storage/records';
import { StemAudioEngine } from '../../audio/stemSynth';
import {
  COUNTDOWN_SECONDS,
  advancePlayback,
  clearAllPressedLanes,
  finalizeSongEnd,
} from '../../game/engine';
import { HighwayRenderer } from '../../game/renderer';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import { buildRoadSong } from '../../game/rendering/roadStyle';
import { finishTime } from '../../game/songBounds';
import type { EngineState } from '../../game/types';
import type { DrillControls } from './useDrill';
import type { EngineRefs } from './useEngineRefs';
import type { Feedback } from './useFeedback';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';
import type { Progress } from './useProgress';
import type { RunScoring } from './useRunScoring';
import type { ScreenState } from './useScreenState';
import type { StemUi } from './useStemUi';
import type { Transport } from './useTransport';
import { END_FADE_SEC, formatClock, planStart } from './helpers';
import { finishRun } from './finishRun';

interface GameLoopOptions {
  refs: EngineRefs;
  screen: ScreenState;
  library: LibraryStore;
  progress: Progress;
  settings: PlayerSettings;
  scoring: RunScoring;
  feedback: Feedback;
  stemUi: StemUi;
  drill: DrillControls;
  transport: Transport;
  timeDisplayRef: RefObject<HTMLSpanElement | null>;
}

/**
 * Creates the Canvas renderer and Web Audio engine, runs the 60fps loop that
 * drives them, and handles the tab losing focus. Runs once: every value the
 * effect depends on must keep its identity across renders.
 */
export function useGameLoop({
  refs,
  screen,
  library,
  progress,
  settings,
  scoring,
  feedback,
  stemUi,
  drill,
  transport,
  timeDisplayRef,
}: GameLoopOptions) {
  const { mountRef, rendererRef, audioRef, stateRef, bundleRef } = refs;
  const { countdownRef, clockHeldRef, drillRef, activePointersRef, wakeRenderRef } = refs;
  const { setPhase, setCountdownDisplay, setRunResult, setSummaryBest, setFinale } = screen;
  const { previewPausedRef } = screen;
  const { allBundlesRef } = library;
  const { reloadRecords, setBestMissesMap, setCareer } = progress;
  const { venueMotionRef, flowOf, speedAt, tierPrefsRef, commitTierPrefs } = settings;
  const { scorerRef, hudRef, sceneTakeRef, refreshRunUi, startRun } = scoring;
  const { outputLagSec, clockRate, applyFeedbackEffects } = feedback;
  const { syncStemUi, syncBodyState } = stemUi;
  const { finishPassRef } = drill;
  const { pauseGame, cancelPreviewDecode } = transport;

  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const renderer = new HighwayRenderer(host);
    const audio = new StemAudioEngine();
    audio.load(bundleRef.current);

    rendererRef.current = renderer;
    renderer.setRoadSongSource((song) =>
      buildRoadSong(song, recordFor(loadRecords(), song), sceneTakeRef.current)
    );
    audioRef.current = audio;
    renderer.setMotion(venueMotionRef.current);
    renderer.setFlowSource(flowOf);

    document.body.dataset.lanes = String(stateRef.current.laneCount);
    syncBodyState(stateRef.current.phase);

    // ?autostart=1 support for direct entry / automated verification
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      const initS = stateRef.current;
      const { useCountdown, startTime } = planStart(
        initS,
        speedAt(initS, 0),
        renderer.getGeometry()
      );
      stateRef.current = { ...initS, phase: 'playing', songTime: startTime };
      countdownRef.current = useCountdown ? COUNTDOWN_SECONDS : 0;
      startRun();
      setPhase('playing');
      audio.setFocusMix(true, initS.activeStem);
      if (useCountdown) {
        setCountdownDisplay(COUNTDOWN_SECONDS);
      } else {
        setCountdownDisplay(null);
        audio.start(0);
      }
      syncBodyState('playing');
    } else {
      // Queue default song background preview on the Song Menu at full balanced mix
      audio.setFocusMix(false, stateRef.current.activeStem);
      audio.start(0);
    }

    let lastTime = performance.now();
    let rafId = 0;
    let loopActive = true;
    let disposed = false;
    let lastClockText = '';
    let lastCountdownShown: number | null = countdownRef.current > 0 ? COUNTDOWN_SECONDS : null;

    const showCountdown = (count: number | null) => {
      if (count === lastCountdownShown) return;
      lastCountdownShown = count;
      setCountdownDisplay(count);
    };

    const paintClock = (seconds: number) => {
      const formatted = formatClock(seconds);
      if (timeDisplayRef.current && formatted !== lastClockText) {
        lastClockText = formatted;
        timeDisplayRef.current.textContent = formatted;
      }
    };

    const advanceTo = (s: EngineState, time: number) => {
      const { state: advanced, events } = advancePlayback(s, time);
      stateRef.current = advanced;
      if (events.length > 0) {
        applyFeedbackEffects(events);
      }
    };

    /** Holds highway & audio frozen at s.songTime while 3 -> 2 -> 1 counts down. */
    const stepCountdown = (s: EngineState, dt: number) => {
      countdownRef.current = Math.max(0, countdownRef.current - dt);
      if (countdownRef.current > 0) {
        showCountdown(Math.min(COUNTDOWN_SECONDS, Math.max(1, Math.ceil(countdownRef.current))));
        return;
      }
      // Before 0:00 the lead-in step starts the audio.
      if (s.songTime >= 0) audio.start(s.songTime);
      showCountdown(null);
    };

    /** Short silent run-up after a start countdown (see getStartLeadInSec). */
    const stepLeadIn = (s: EngineState, dt: number) => {
      const nextTime = Math.min(0, s.songTime + dt * (drillRef.current?.view.rate ?? 1));
      if (nextTime >= 0) audio.start(0);
      advanceTo(s, nextTime);
    };

    /** The music is over: settle held notes, score and save the run, show the wrap-up. */
    const endSong = (s: EngineState, finishAt: number, wrapped: boolean) => {
      if (wrapped || finishAt >= s.song.duration) audio.pause();
      else audio.fadeOut(END_FADE_SEC);
      countdownRef.current = 0;
      activePointersRef.current.clear();
      const ended = { ...finalizeSongEnd(s), songTime: finishAt };
      stateRef.current = ended;
      setCountdownDisplay(null);
      const scorer = scorerRef.current;
      if (scorer) {
        // Sustains still held when the song ends count as carried.
        applyFeedbackEffects(
          s.stems[s.activeStem].activeHolds
            .filter((hold) => !hold.lifted)
            .map((hold) => ({
              type: 'hold_complete' as const,
              stem: s.activeStem,
              lanes: [],
              songTime: finishAt,
              chord: false,
              holdSec: hold.lengthSec,
              sustains: [{ noteId: hold.noteId, heldSec: hold.lengthSec }],
            }))
        );
        const outcome = finishRun({
          song: ended.song,
          scorer,
          duration: finishAt,
          bundle: bundleRef.current,
          library: allBundlesRef.current,
          tierPrefs: tierPrefsRef.current,
        });
        if (outcome.career) setCareer(outcome.career);
        if (outcome.best) {
          const { key, result } = outcome.best;
          setSummaryBest(result);
          if (result.isNewBest) {
            setBestMissesMap((prev) => ({ ...prev, [key]: result.best }));
          }
        }
        if (outcome.saved) reloadRecords();
        if (outcome.unlockedPrefs) commitTierPrefs(outcome.unlockedPrefs);
        setRunResult(outcome.result);
        setFinale(true);
        renderer.flare();
      }
      setPhase('ended');
      syncStemUi();
      syncBodyState('ended');
      paintClock(finishAt);
    };

    /** Follows the audio clock and ends the song (or drill pass) when it is over. */
    const stepSong = (s: EngineState) => {
      showCountdown(null);
      const tick = audio.tick();
      const lag = outputLagSec();
      const heard = heardSongTime(s.songTime, tick.songTime, lag);
      clockHeldRef.current = lag > 0 && tick.songTime - lag < s.songTime - 0.001;
      // Say why the highway is about to speed up, so it never feels random.
      const cue = flowOf(s.song)?.cues.find((c) => c.time > s.songTime && c.time <= heard);
      if (cue) hudRef.current?.callout(`${cue.label} · faster`, STEM_THEMES[s.activeStem].accent);
      // Usually the end of the file; earlier when only silence is left.
      const finishAt = finishTime(s.song);
      const loop = drillRef.current;
      if (loop && (tick.wrapped || heard >= Math.min(loop.section.end + 0.3, finishAt))) {
        // A drill loops instead of ending, and is never scored or recorded.
        finishPassRef.current();
      } else if (tick.wrapped || heard >= finishAt) {
        endSong(s, finishAt, tick.wrapped);
      } else {
        advanceTo(s, heard);
      }
    };

    /** Sustain points tick up for as long as the note is held. */
    const scoreFrame = () => {
      const live = stateRef.current;
      if (countdownRef.current <= 0 && live.songTime > 0) {
        scorerRef.current?.sustain(
          live.activeStem,
          live.stems[live.activeStem].activeHolds,
          live.songTime - (live.inputOffsetSec ?? 0)
        );
      }
      scorerRef.current?.advance(Math.max(0, live.songTime));
      refreshRunUi();
    };

    const stepPlaying = (s: EngineState, dt: number) => {
      clockHeldRef.current = false;
      if (countdownRef.current > 0) stepCountdown(s, dt);
      else if (s.songTime < 0) stepLeadIn(s, dt);
      else stepSong(s);

      if (stateRef.current.phase === 'playing') scoreFrame();
      paintClock(Math.max(0, stateRef.current.songTime));
    };

    const scheduleNext = () => {
      if (disposed || !loopActive) return;
      rafId = requestAnimationFrame(frame);
    };

    const wakeLoop = () => {
      if (disposed) return;
      if (stateRef.current.phase === 'paused' && !document.hidden) {
        renderer.render(stateRef.current, 1 / 60);
      }
      if (!loopActive && !document.hidden) {
        loopActive = true;
        lastTime = performance.now();
        scheduleNext();
      }
    };
    wakeRenderRef.current = wakeLoop;

    const frame = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const s = stateRef.current;
      if (s.phase === 'title') audio.tick();
      else if (s.phase === 'playing') stepPlaying(s, dt);

      renderer.render(stateRef.current, dt, clockRate(stateRef.current));

      if (renderer.isIdle(stateRef.current)) {
        loopActive = false;
        rafId = 0;
        return;
      }

      scheduleNext();
    };

    const releaseAll = () => {
      activePointersRef.current.clear();
      if (stateRef.current.pressedLanes.some(Boolean)) {
        stateRef.current = clearAllPressedLanes(stateRef.current);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        releaseAll();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        loopActive = false;
        if (stateRef.current.phase === 'playing') {
          pauseGame();
        } else if (stateRef.current.phase === 'title') {
          audioRef.current?.pause();
        }
      } else {
        if (stateRef.current.phase === 'title' && !previewPausedRef.current) {
          audioRef.current?.start();
        }
        wakeLoop();
      }
    };

    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVisibility);
    scheduleNext();

    return () => {
      disposed = true;
      loopActive = false;
      wakeRenderRef.current = () => {};
      cancelPreviewDecode();
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.dispose();
      audio.dispose();
      rendererRef.current = null;
      audioRef.current = null;
    };
    // The refs, setters and callbacks below are all stable, so this mounts once.
  }, [
    activePointersRef,
    allBundlesRef,
    applyFeedbackEffects,
    audioRef,
    bundleRef,
    cancelPreviewDecode,
    clockHeldRef,
    clockRate,
    commitTierPrefs,
    countdownRef,
    drillRef,
    finishPassRef,
    flowOf,
    hudRef,
    mountRef,
    outputLagSec,
    pauseGame,
    previewPausedRef,
    refreshRunUi,
    reloadRecords,
    rendererRef,
    sceneTakeRef,
    scorerRef,
    setBestMissesMap,
    setCareer,
    setCountdownDisplay,
    setFinale,
    setPhase,
    setRunResult,
    setSummaryBest,
    speedAt,
    startRun,
    stateRef,
    syncBodyState,
    syncStemUi,
    tierPrefsRef,
    timeDisplayRef,
    venueMotionRef,
    wakeRenderRef,
  ]);
}
