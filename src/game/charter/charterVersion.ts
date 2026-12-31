/** Bump when the engines change so saved library tracks get re-charted. */
export const CHARTER_VERSION = 2;

/**
 * Smaller improvements to the engines (timing, drum pieces, note detection). Saved tracks are
 * NOT re-charted for these, so their best scores stay; the song card offers it.
 */
export const CHART_REVISION = 18;
/**
 * First revision with the two-thumb drum habits (`drumHands.ts`). Harder tiers
 * follow them only on charts made with them, so older tracks and their tier
 * bests do not change until the player updates the chart.
 */
export const HAND_DRUMS_REVISION = 18;
