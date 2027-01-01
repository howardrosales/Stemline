import { RefObject, useEffect } from 'react';
import { recordFor } from '../../game/meta/records';
import { loadRecords } from '../../storage/records';
import { StemAudioEngine } from '../../audio/stemSynth';
import { HighwayRenderer } from '../../game/renderer';
import { buildRoadSong } from '../../game/rendering/roadStyle';
import type { EngineRefs } from './useEngineRefs';
import type { PlayerSettings } from './usePlayerSettings';
import type { RunScoring } from './useRunScoring';
import type { StemUi } from './useStemUi';
import { formatClock } from './helpers';

interface GameLoopOptions {
  refs: EngineRefs;
  settings: PlayerSettings;
  scoring: RunScoring;
  stemUi: StemUi;
  cancelPreviewDecode: () => void;
  timeDisplayRef: RefObject<HTMLSpanElement | null>;
}

/**
 * Creates the Canvas renderer and Web Audio engine, runs the 60fps loop that
 * steps the session and draws it, and tells the session when the tab loses focus.
 * Runs once: every value the effect depends on must keep its identity across renders.
 */
export function useGameLoop({
  refs,
  settings,
  scoring,
  stemUi,
  cancelPreviewDecode,
  timeDisplayRef,
}: GameLoopOptions) {
  const { session, mountRef, rendererRef, bundleRef, wakeRenderRef } = refs;
  const { venueMotionRef, musicReactionRef, flowOf } = settings;
  const { scorerRef, refreshRunUi } = scoring;
  const { syncBodyState } = stemUi;

  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const renderer = new HighwayRenderer(host);
    const audio = new StemAudioEngine();

    rendererRef.current = renderer;
    renderer.setRoadSongSource((song) =>
      buildRoadSong(song, recordFor(loadRecords(), song))
    );
    session.attachAudio(audio, bundleRef.current);
    renderer.setMotion(venueMotionRef.current);
    renderer.setReactive(musicReactionRef.current);
    renderer.setFlowSource(flowOf);

    document.body.dataset.lanes = '4';
    syncBodyState(session.state.phase);

    // ?autostart=1 support for direct entry / automated verification
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') void session.launch(bundleRef.current);
    // Otherwise queue the song's preview on the menu, at the full balanced mix.
    else session.startPreview();

    let lastTime = performance.now();
    let rafId = 0;
    let loopActive = true;
    let disposed = false;
    let lastClockText = '';

    const paintClock = (seconds: number) => {
      const formatted = formatClock(seconds);
      if (timeDisplayRef.current && formatted !== lastClockText) {
        lastClockText = formatted;
        timeDisplayRef.current.textContent = formatted;
      }
    };

    /** Sustain points tick up for as long as the note is held. */
    const scoreFrame = () => {
      const live = session.state;
      if (session.countdown <= 0 && live.songTime > 0) {
        scorerRef.current?.sustain(
          live.activeStem,
          live.stems[live.activeStem].activeHolds,
          live.songTime - (live.inputOffsetSec ?? 0)
        );
      }
      scorerRef.current?.advance(Math.max(0, live.songTime));
      refreshRunUi();
    };

    const scheduleNext = () => {
      if (disposed || !loopActive) return;
      rafId = requestAnimationFrame(frame);
    };

    const wakeLoop = () => {
      if (disposed) return;
      if (session.state.phase === 'paused' && !document.hidden) {
        renderer.render(session.state, 1 / 60);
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

      const wasPlaying = session.state.phase === 'playing';
      session.step(dt);
      if (wasPlaying) {
        if (session.state.phase === 'playing') scoreFrame();
        paintClock(Math.max(0, session.state.songTime));
      }

      renderer.setStemMotion(audio.stemMotion());
      renderer.render(session.state, dt, session.clockRate());

      if (renderer.isIdle(session.state)) {
        loopActive = false;
        rafId = 0;
        return;
      }

      scheduleNext();
    };

    const releaseAll = () => session.releaseAll();

    const onVisibility = () => {
      if (document.hidden) {
        session.hide();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        loopActive = false;
      } else {
        session.show();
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
      session.detachAudio();
      audio.dispose();
      rendererRef.current = null;
    };
    // The refs and callbacks below are all stable, so this mounts once.
  }, [
    bundleRef,
    cancelPreviewDecode,
    flowOf,
    mountRef,
    musicReactionRef,
    refreshRunUi,
    rendererRef,
    scorerRef,
    session,
    syncBodyState,
    timeDisplayRef,
    venueMotionRef,
    wakeRenderRef,
  ]);
}
