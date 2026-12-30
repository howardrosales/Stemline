import { PointerEvent, useCallback } from 'react';
import type { EngineRefs } from './useEngineRefs';

/** Multi-touch / pointer whole-column lane handlers for the highway surface. */
export function usePointerLanes({ session, rendererRef }: EngineRefs) {
  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      const s = session.state;
      const renderer = rendererRef.current;
      if (session.view.settingsOpen || s.phase !== 'playing' || !renderer) return;

      session.unlockAudio();

      const lane = renderer.screenToLane(e.clientX, e.clientY, s.laneCount);
      if (lane === -1) return;

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore NotFoundError on cancelled/synthetic pointers so hits are never dropped
      }
      session.pointerDown(e.pointerId, lane, e.timeStamp);
    },
    [rendererRef, session]
  );

  const handlePointerUpOrCancel = useCallback(
    (e: PointerEvent<HTMLDivElement>) => session.pointerUp(e.pointerId, e.timeStamp),
    [session]
  );

  return { handlePointerDown, handlePointerUpOrCancel };
}
