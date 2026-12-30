import { PointerEvent, RefObject, useCallback } from 'react';
import { handleLanePress, handleLaneRelease, setLanePressed } from '../../game/engine';
import type { EngineRefs } from './useEngineRefs';
import type { Feedback } from './useFeedback';

/** Multi-touch / pointer whole-column lane handlers for the highway surface. */
export function usePointerLanes(
  refs: EngineRefs,
  { applyFeedbackEffects, liveSongTime }: Feedback,
  settingsOpenRef: RefObject<boolean>
) {
  const { stateRef, rendererRef, audioRef, countdownRef, activePointersRef } = refs;

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (settingsOpenRef.current) return;
      const s = stateRef.current;
      const renderer = rendererRef.current;
      if (s.phase !== 'playing' || !renderer) return;

      audioRef.current?.unlockFromGesture();

      const lane = renderer.screenToLane(e.clientX, e.clientY, s.laneCount);
      if (lane === -1) return;

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore NotFoundError on cancelled/synthetic pointers so hits are never dropped
      }
      activePointersRef.current.set(e.pointerId, lane);

      // Counting back in: note the finger (to pick a sustain up again), judge nothing.
      if (countdownRef.current > 0) {
        stateRef.current = setLanePressed(s, lane, true);
        return;
      }

      const { state: next, events } = handleLanePress(s, lane, liveSongTime(s, e.timeStamp));
      stateRef.current = next;
      applyFeedbackEffects(events, true);
    },
    [
      activePointersRef,
      applyFeedbackEffects,
      audioRef,
      countdownRef,
      liveSongTime,
      rendererRef,
      settingsOpenRef,
      stateRef,
    ]
  );

  const handlePointerUpOrCancel = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const lane = activePointersRef.current.get(e.pointerId);
      if (lane === undefined) return;
      activePointersRef.current.delete(e.pointerId);

      for (const activeLane of activePointersRef.current.values()) {
        if (activeLane === lane) return;
      }

      const s = stateRef.current;
      const { state: next, events } = handleLaneRelease(s, lane, liveSongTime(s, e.timeStamp));
      stateRef.current = next;
      applyFeedbackEffects(events, true);
    },
    [activePointersRef, applyFeedbackEffects, liveSongTime, stateRef]
  );

  return { handlePointerDown, handlePointerUpOrCancel };
}
