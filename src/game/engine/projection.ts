/** Maps song time onto highway depth. */
import { BASE_LOOKAHEAD_SEC } from '../types';

export function getLookaheadSec(scrollSpeed: number): number {
  const clamped = Math.max(0.5, Math.min(2.5, scrollSpeed));
  return BASE_LOOKAHEAD_SEC / clamped;
}

/**
 * True 3D pinhole perspective projection ratio d:
 * 0 = far horizon, 1 = judgment line, >1 = past judgment line toward player.
 * Maps constant-speed world travel along the tilted highway plane using exact 1/Z
 * division matching the fretboard trapezoid ratio (q = judgeHalfW / topHalfW),
 * eliminating aspect-ratio squishing and judgment-line velocity kinks.
 */
export function projectTimeToDepth(
  noteTime: number,
  songTime: number,
  lookaheadSec: number,
  perspectiveRatio = 3.2
): number {
  const safeLookahead = Math.max(0.05, lookaheadSec);
  const q = Math.max(1.2, perspectiveRatio);
  const rem = (noteTime - songTime) / safeLookahead;
  const minZ = 0.15;
  const z = 1 + (q - 1) * rem;

  if (z <= minZ) {
    // Passed behind the near camera plane: continue monotonically past cull depth
    const remAtMin = (minZ - 1) / (q - 1);
    const depthAtMin = (1 - remAtMin) / minZ;
    return depthAtMin + (minZ - z) * 4;
  }

  return (1 - rem) / z;
}
