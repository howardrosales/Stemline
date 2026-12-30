/** What the three note passes need to know about the frame being drawn. */
import type { LaneCount } from '../../types';
import type { StemRenderIndex } from '../sceneBuilder';

export interface NoteFrame {
  stem: StemRenderIndex;
  statuses: Uint8Array;
  /** 1 = a sustain let go part-way; its gem is not drawn again. */
  dropped: Uint8Array;
  songTime: number;
  lookahead: number;
  laneCount: LaneCount;
  nativeLaneCount: LaneCount;
  /** Brightness of pending notes, lowered while the part is ducked. */
  dimFactor: number;
  stageAlpha: number;
  /** The menu preview draws every note as pending. */
  isTitle: boolean;
  /** Song seconds covered by half a puck. */
  halfSpanSec: number;
  minSearchTime: number;
  maxSearchTime: number;
}
