export interface HighwayGeometry {
  w: number;
  h: number;
  dpr: number;
  topY: number;
  judgeY: number;
  bottomY: number;
  depthSpan: number;
  topHalfW: number;
  judgeHalfW: number;
  invJudgeHalfW: number;
  bottomDepth: number;
  exitCullDepth: number;
  bottomHalfW: number;
  halfWDiff: number;
  centerX: number;
  perspectiveRatio: number;
  lookaheadScale: number;
  isCompact: boolean;
  // Precomputed receptor perspective row geometry
  receptorBackY: number;
  receptorFrontY: number;
  receptorMidY: number;
  receptorBackHalfSpan: number;
  receptorFrontHalfSpan: number;
}

export interface LaneLayoutCache {
  laneCount: number;
  topEdges: Float32Array;
  botEdges: Float32Array;
  receptorBackCx: Float32Array;
  receptorFrontCx: Float32Array;
  receptorBackHalfW: number;
  receptorFrontHalfW: number;
  receptorMidHalf: number;
  judgeCenters: Float32Array;
  judgeLaneW: number;
}

export const RECEPTOR_BACK_DEPTH = 0.962;
export const RECEPTOR_FRONT_DEPTH = 1.038;
export const REF_PERSPECTIVE_RATIO = 3.2;

export function computeGeometry(w: number, h: number, dpr: number): HighwayGeometry {
  const safeW = Math.max(1, w);
  const safeH = Math.max(1, h);
  const isCompact = safeW < 640;

  const topY = isCompact ? Math.max(72, safeH * 0.085) : Math.max(64, safeH * 0.085);
  const judgeY = isCompact ? safeH * 0.80 : safeH * 0.82;
  const bottomY = safeH + 16;
  const depthSpan = Math.max(1, judgeY - topY);

  const judgeHalfW = isCompact ? safeW * 0.48 : Math.min(safeW * 0.34, 340);
  const topHalfW = isCompact ? judgeHalfW * 0.23 : judgeHalfW * 0.19;
  const halfWDiff = judgeHalfW - topHalfW;
  const bottomDepth = (bottomY - topY) / depthSpan;
  const bottomHalfW = topHalfW + bottomDepth * halfWDiff;
  const perspectiveRatio = judgeHalfW / Math.max(1, topHalfW);

  // Preserve the original judgment-line pixel velocity (q * depthSpan / lookahead)
  // after pushing the far horizon higher and narrower.
  const refTopY = isCompact ? Math.max(112, safeH * 0.145) : Math.max(100, safeH * 0.145);
  const refDepthSpan = Math.max(1, judgeY - refTopY);
  const lookaheadScale = (perspectiveRatio / REF_PERSPECTIVE_RATIO) * (depthSpan / refDepthSpan);

  const receptorBackY = topY + RECEPTOR_BACK_DEPTH * depthSpan;
  const receptorFrontY = topY + RECEPTOR_FRONT_DEPTH * depthSpan;
  const receptorBackHalfSpan = topHalfW + RECEPTOR_BACK_DEPTH * halfWDiff;
  const receptorFrontHalfSpan = topHalfW + RECEPTOR_FRONT_DEPTH * halfWDiff;

  return {
    w: safeW,
    h: safeH,
    dpr: Math.min(Math.max(1, dpr), 2),
    topY,
    judgeY,
    bottomY,
    depthSpan,
    topHalfW,
    judgeHalfW,
    invJudgeHalfW: 1 / Math.max(1, judgeHalfW),
    bottomDepth,
    exitCullDepth: bottomDepth + 0.16,
    bottomHalfW,
    halfWDiff,
    centerX: safeW * 0.5,
    perspectiveRatio,
    lookaheadScale,
    isCompact,
    receptorBackY,
    receptorFrontY,
    receptorMidY: (receptorBackY + receptorFrontY) * 0.5,
    receptorBackHalfSpan,
    receptorFrontHalfSpan,
  };
}

export function computeLaneLayout(g: HighwayGeometry, laneCount: number): LaneLayoutCache {
  const topEdges = new Float32Array(laneCount + 1);
  const botEdges = new Float32Array(laneCount + 1);
  for (let i = 0; i <= laneCount; i++) {
    const frac = i / laneCount;
    topEdges[i] = g.centerX - g.topHalfW + frac * g.topHalfW * 2;
    botEdges[i] = g.centerX - g.bottomHalfW + frac * g.bottomHalfW * 2;
  }

  const receptorBackCx = new Float32Array(laneCount);
  const receptorFrontCx = new Float32Array(laneCount);
  const judgeCenters = new Float32Array(laneCount);
  for (let i = 0; i < laneCount; i++) {
    const frac = (i + 0.5) / laneCount;
    receptorBackCx[i] = g.centerX - g.receptorBackHalfSpan + frac * g.receptorBackHalfSpan * 2;
    receptorFrontCx[i] = g.centerX - g.receptorFrontHalfSpan + frac * g.receptorFrontHalfSpan * 2;
    judgeCenters[i] = g.centerX - g.judgeHalfW + frac * g.judgeHalfW * 2;
  }

  const receptorBackHalfW = ((g.receptorBackHalfSpan * 2) / laneCount) * 0.36;
  const receptorFrontHalfW = ((g.receptorFrontHalfSpan * 2) / laneCount) * 0.38;

  return {
    laneCount,
    topEdges,
    botEdges,
    receptorBackCx,
    receptorFrontCx,
    receptorBackHalfW,
    receptorFrontHalfW,
    receptorMidHalf: (receptorBackHalfW + receptorFrontHalfW) * 0.24,
    judgeCenters,
    judgeLaneW: (g.judgeHalfW * 2) / laneCount,
  };
}

export function depthToY(g: HighwayGeometry, depth: number): number {
  return g.topY + depth * g.depthSpan;
}

export function halfWidthAtDepth(g: HighwayGeometry, depth: number): number {
  return g.topHalfW + depth * g.halfWDiff;
}

export function laneCenterX(g: HighwayGeometry, depth: number, lane: number, laneCount: number): number {
  const halfW = g.topHalfW + depth * g.halfWDiff;
  return g.centerX - halfW + ((lane + 0.5) / laneCount) * halfW * 2;
}

export function mapScreenToLane(
  g: HighwayGeometry,
  x: number,
  y: number,
  laneCount: number
): number {
  if (y < g.topY - 8) return -1;
  if (g.isCompact) {
    const clampedX = Math.max(0, Math.min(g.w - 0.01, x));
    return Math.floor((clampedX / g.w) * laneCount);
  }
  const left = g.centerX - g.judgeHalfW;
  const right = g.centerX + g.judgeHalfW;
  if (x < left - 36 || x > right + 36) return -1;
  const norm = Math.max(0, Math.min(0.9999, (x - left) / (right - left)));
  return Math.floor(norm * laneCount);
}
