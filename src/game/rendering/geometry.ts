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
  /** Horizontal scale factor relative to the canonical PC highway (340px half-width = 1.0). */
  unitScale: number;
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

// Canonical PC highway proportions (1280×720 reference: judgeHalfW=340, topHalfW=64.6, depthSpan=526.4)
export const PC_TOP_WIDTH_RATIO = 0.19;
export const PC_PERSPECTIVE_RATIO = 1 / PC_TOP_WIDTH_RATIO;
export const PC_UNIT_HALF_W = 340;
export const PC_HIGHWAY_ASPECT = 526.4 / 340; // depthSpan / judgeHalfW
const PC_REF_LOOKAHEAD_SCALE = (PC_PERSPECTIVE_RATIO / REF_PERSPECTIVE_RATIO) * (526.4 / 486);

export function computeGeometry(w: number, h: number, dpr: number): HighwayGeometry {
  const safeW = Math.max(1, w);
  const safeH = Math.max(1, h);
  const isCompact = safeW < 640;

  const maxTopY = isCompact ? Math.max(72, safeH * 0.085) : Math.max(64, safeH * 0.085);
  const judgeY = isCompact ? safeH * 0.80 : safeH * 0.82;
  const bottomY = safeH + 16;
  const availDepthSpan = Math.max(1, judgeY - maxTopY);

  let judgeHalfW = isCompact ? safeW * 0.48 : Math.min(safeW * 0.34, PC_UNIT_HALF_W);
  let depthSpan = judgeHalfW * PC_HIGHWAY_ASPECT;

  // Keep the exact PC trapezoid ratio everywhere: shrink depthSpan on portrait phones,
  // or shrink judgeHalfW on ultra-short landscape windows.
  if (depthSpan > availDepthSpan) {
    depthSpan = availDepthSpan;
    judgeHalfW = Math.min(judgeHalfW, depthSpan / PC_HIGHWAY_ASPECT);
  }

  const topY = judgeY - depthSpan;
  const topHalfW = judgeHalfW * PC_TOP_WIDTH_RATIO;
  const halfWDiff = judgeHalfW - topHalfW;
  const bottomDepth = (bottomY - topY) / depthSpan;
  const bottomHalfW = topHalfW + bottomDepth * halfWDiff;
  const perspectiveRatio = judgeHalfW / Math.max(1, topHalfW);
  const unitScale = judgeHalfW / PC_UNIT_HALF_W;

  // Identical travel time & visual beat spacing across PC and mobile.
  const lookaheadScale = PC_REF_LOOKAHEAD_SCALE;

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
    unitScale,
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
  if (g.isCompact) {
    // Allow whole-column touch anywhere below the top HUD/stem bar on portrait phones.
    const touchTopY = Math.min(g.topY - 8, 112);
    if (y < touchTopY) return -1;
    const clampedX = Math.max(0, Math.min(g.w - 0.01, x));
    return Math.floor((clampedX / g.w) * laneCount);
  }
  if (y < g.topY - 8) return -1;
  const left = g.centerX - g.judgeHalfW;
  const right = g.centerX + g.judgeHalfW;
  if (x < left - 36 || x > right + 36) return -1;
  const norm = Math.max(0, Math.min(0.9999, (x - left) / (right - left)));
  return Math.floor(norm * laneCount);
}
