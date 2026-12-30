import { RefObject, useEffect, useLayoutEffect, useState } from 'react';
import type { HighwayRenderer } from '../../game/renderer';
import { MENU_EXIT_MS } from './helpers';

/**
 * The move between menu and play: glides the highway to its new place and keeps
 * the menu mounted for its exit animation. Returns whether it is still mounted.
 */
export function useMenuTransition(
  inMenu: boolean,
  rendererRef: RefObject<HighwayRenderer | null>,
  venueMotionRef: RefObject<boolean>
) {
  // The highway has one place in the menu and another in play. Move between them
  // before the browser paints, so the new layout is never seen jumping in.
  useLayoutEffect(() => {
    rendererRef.current?.relayout(
      venueMotionRef.current && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  }, [inMenu, rendererRef, venueMotionRef]);

  // The menu outlives the title phase by one exit animation.
  const [menuLingering, setMenuLingering] = useState<boolean>(true);
  useEffect(() => {
    if (inMenu) {
      setMenuLingering(true);
      return;
    }
    const timer = setTimeout(() => setMenuLingering(false), MENU_EXIT_MS);
    return () => clearTimeout(timer);
  }, [inMenu]);

  return menuLingering;
}
