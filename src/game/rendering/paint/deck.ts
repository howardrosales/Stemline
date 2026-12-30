/** Paints the static road surface onto its cached layer. */
import type { LaneCount, StemId } from '../../types';
import type { STEM_THEMES } from '../atmosphere';
import type { HighwayGeometry, LaneLayoutCache } from '../geometry';
import { AnyCanvasCtx, trapezoidQuadPath } from './canvas';

export function paintDeck(
  ctx: AnyCanvasCtx,
  g: HighwayGeometry,
  laneCount: LaneCount,
  layout: LaneLayoutCache,
  theme: (typeof STEM_THEMES)[StemId]
): void {
  ctx.setTransform(g.dpr, 0, 0, g.dpr, 0, 0);

  const verticalGradient = () => ctx.createLinearGradient(0, g.topY, 0, g.bottomY);

  // 1. Fretboard trapezoid slab, fading in from transparent at the far horizon
  trapezoidQuadPath(
    ctx,
    g.centerX - g.topHalfW,
    g.centerX + g.topHalfW,
    g.topY,
    g.centerX - g.bottomHalfW,
    g.centerX + g.bottomHalfW,
    g.bottomY
  );
  const deckGrad = verticalGradient();
  deckGrad.addColorStop(0, 'rgba(18, 21, 27, 0)');
  deckGrad.addColorStop(0.22, theme.deck[0]);
  deckGrad.addColorStop(0.55, theme.deck[1]);
  deckGrad.addColorStop(1, theme.deck[2]);
  ctx.fillStyle = deckGrad;
  ctx.fill();

  // 2. Alternating lane depth strips
  const stripGrad = verticalGradient();
  stripGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  stripGrad.addColorStop(0.22, 'rgba(255, 255, 255, 0.018)');
  stripGrad.addColorStop(1, 'rgba(255, 255, 255, 0.018)');
  ctx.fillStyle = stripGrad;
  for (let i = 1; i < laneCount; i += 2) {
    trapezoidQuadPath(
      ctx,
      layout.topEdges[i],
      layout.topEdges[i + 1],
      g.topY,
      layout.botEdges[i],
      layout.botEdges[i + 1],
      g.bottomY
    );
    ctx.fill();
  }

  // 3. Lane divider hairlines, batched into one path
  const dividerGrad = verticalGradient();
  dividerGrad.addColorStop(0, 'rgba(244, 242, 237, 0)');
  dividerGrad.addColorStop(0.22, 'rgba(244, 242, 237, 0.08)');
  dividerGrad.addColorStop(1, 'rgba(244, 242, 237, 0.08)');
  ctx.beginPath();
  for (let i = 1; i < laneCount; i++) {
    ctx.moveTo(layout.topEdges[i], g.topY);
    ctx.lineTo(layout.botEdges[i], g.bottomY);
  }
  ctx.strokeStyle = dividerGrad;
  ctx.lineWidth = 1;
  ctx.stroke();
}
