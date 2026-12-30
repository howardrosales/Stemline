import { RefObject, useCallback } from 'react';
import { heardSongTime } from '../../audio/outputLatency';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import { EngineFeedbackEvent, EngineState, SPATIAL_STEM_ORDER } from '../../game/types';
import type { EngineRefs } from './useEngineRefs';
import type { RunScoring } from './useRunScoring';

/**
 * Input timing in, and the sight and sound of what the engine decided out.
 */
export function useFeedback(
  refs: EngineRefs,
  scoring: RunScoring,
  latencySyncRef: RefObject<boolean>,
  syncStemUi: () => void
) {
  const { stateRef, audioRef, rendererRef, countdownRef, clockHeldRef, drillRef } = refs;
  const { scorerRef, hudRef, roadRef, refreshRunUi, celebrate } = scoring;

  const outputLagSec = useCallback(
    () => (latencySyncRef.current ? (audioRef.current?.getOutputLagSec() ?? 0) : 0),
    [audioRef, latencySyncRef]
  );

  /**
   * Tap time straight from the audio clock, not the last animation frame.
   * `eventMs` is when the finger or key moved, which can be before the handler runs.
   */
  const liveSongTime = useCallback(
    (s: EngineState, eventMs: number) => {
      const audio = audioRef.current;
      if (s.songTime < 0 || countdownRef.current > 0 || !audio) return s.songTime;
      const now = heardSongTime(s.songTime, audio.getSongTime(), outputLagSec());
      const live = now > s.songTime && now - s.songTime < 0.1 ? now : s.songTime;
      const waited = (performance.now() - eventMs) / 1000;
      // Ignore timestamps from another time base.
      if (!(waited > 0 && waited < 0.1) || clockHeldRef.current) return live;
      return live - waited * (drillRef.current?.view.rate ?? 1);
    },
    [audioRef, clockHeldRef, countdownRef, drillRef, outputLagSec]
  );

  /** How fast the drawn clock is moving right now: 0 while anything holds it. */
  const clockRate = useCallback(
    (s: EngineState) =>
      s.phase === 'playing' && countdownRef.current <= 0 && !clockHeldRef.current
        ? (drillRef.current?.view.rate ?? 1)
        : 0,
    [clockHeldRef, countdownRef, drillRef]
  );

  const applyFeedbackEffects = useCallback(
    (events: EngineFeedbackEvent[], flushNow = false) => {
      const audio = audioRef.current;
      const renderer = rendererRef.current;
      const s = stateRef.current;
      let duckDirty = false;

      if (renderer && (flushNow || events.some((ev) => (ev.changedNotes?.length ?? 0) > 0))) {
        renderer.flushSnapshot(s, clockRate(s));
      }

      const drill = drillRef.current;
      if (drill) {
        for (const ev of events) {
          if (ev.type === 'hit' || ev.type === 'hold_start') drill.hits += 1;
          else if (ev.type === 'miss' && !ev.stale) drill.misses += 1;
          // Warming up before the first note is not a mistake.
          else if (
            ev.type === 'empty_tap' &&
            ev.overstrum &&
            ev.songTime >= drill.section.start + 0.3
          ) {
            drill.strays += 1;
          }
        }
      }
      const callouts = scorerRef.current?.apply(events) ?? [];
      for (const callout of callouts) celebrate(callout);
      if (events.length > 0) {
        roadRef.current.apply(events);
        refreshRunUi();
      }

      for (const ev of events) {
        if (ev.type === 'miss' && !ev.stale)
          renderer?.showTimingFeedback(ev.timingDelta ?? 0, true);
        if (ev.type === 'switch' && (s.phase === 'playing' || s.phase === 'paused')) {
          hudRef.current?.callout(STEM_THEMES[ev.stem].venue, STEM_THEMES[ev.stem].accent);
        }
        if (ev.type === 'hit' || ev.type === 'hold_start' || ev.type === 'hold_complete') {
          if (renderer) {
            for (const lane of ev.lanes) {
              renderer.spawnHitBurst(lane, s.laneCount, ev.chord);
            }
            if ((ev.type === 'hit' || ev.type === 'hold_start') && ev.timingDelta !== undefined) {
              renderer.showTimingFeedback(ev.timingDelta, false);
            }
          }
          // No sound of its own on a hit: as in Guitar Hero, hearing your part is the reward.
          duckDirty = true;
        } else if (ev.type === 'miss' || ev.type === 'hold_fail') {
          duckDirty = true;
        } else if (ev.type === 'empty_tap' && ev.overstrum) {
          audio?.playOverstrum();
          duckDirty = true;
        } else if (ev.type === 'switch') {
          audio?.setActiveStem(ev.stem);
          duckDirty = true;
        }
      }

      if (duckDirty) {
        // The mix always mirrors engine state: cut on a mistake, back on the next hit.
        for (const stem of SPATIAL_STEM_ORDER) {
          audio?.setStemMuted(stem, s.stems[stem].ducked);
        }
        syncStemUi();
      }
    },
    [
      audioRef,
      celebrate,
      clockRate,
      drillRef,
      hudRef,
      refreshRunUi,
      rendererRef,
      roadRef,
      scorerRef,
      stateRef,
      syncStemUi,
    ]
  );

  return { outputLagSec, liveSongTime, clockRate, applyFeedbackEffects };
}

export type Feedback = ReturnType<typeof useFeedback>;
