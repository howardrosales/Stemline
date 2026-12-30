import { useCallback } from 'react';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import { EngineFeedbackEvent } from '../../game/types';
import type { EngineRefs } from './useEngineRefs';
import type { RunScoring } from './useRunScoring';

/** The sight of what the engine decided, and its score. The sound is the session's. */
export function useFeedback({ session, rendererRef }: EngineRefs, scoring: RunScoring) {
  const { scorerRef, hudRef, roadRef, refreshRunUi, celebrate } = scoring;

  const showEvents = useCallback(
    (events: EngineFeedbackEvent[], flushNow: boolean) => {
      const renderer = rendererRef.current;
      const s = session.state;

      if (renderer && (flushNow || events.some((ev) => (ev.changedNotes?.length ?? 0) > 0))) {
        renderer.flushSnapshot(s, session.clockRate());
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
        }
      }
    },
    [celebrate, hudRef, refreshRunUi, rendererRef, roadRef, scorerRef, session]
  );

  return { showEvents };
}

export type Feedback = ReturnType<typeof useFeedback>;
