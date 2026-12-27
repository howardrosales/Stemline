import { LANE_COLORS } from '../types';

export interface LaneColorSet {
  base: string;
  rgb: readonly [number, number, number];
  topHighlight: string;
  capBottom: string;
  frontWall: string;
  tailCap: string;
}

function parseHex(hex: string): [number, number, number] {
  const num = parseInt(hex.charCodeAt(0) === 35 ? hex.slice(1) : hex, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function shadeRgb(rgb: readonly [number, number, number], amount: number): string {
  const target = amount >= 0 ? 255 : 7;
  const t = Math.min(1, Math.abs(amount));
  const r = Math.round(rgb[0] + (target - rgb[0]) * t);
  const g = Math.round(rgb[1] + (target - rgb[1]) * t);
  const b = Math.round(rgb[2] + (target - rgb[2]) * t);
  return `rgb(${r},${g},${b})`;
}

export const LANE_PALETTE: readonly LaneColorSet[] = LANE_COLORS.map((hex) => {
  const rgb = parseHex(hex);
  return {
    base: hex,
    rgb,
    topHighlight: shadeRgb(rgb, 0.22),
    capBottom: shadeRgb(rgb, -0.16),
    frontWall: shadeRgb(rgb, -0.44),
    tailCap: shadeRgb(rgb, 0.25),
  };
});

export const MISSED_RGB: readonly [number, number, number] = [76, 82, 96];
export const MISSED_PALETTE: LaneColorSet = {
  base: '#4C5260',
  rgb: MISSED_RGB,
  topHighlight: shadeRgb(MISSED_RGB, 0.08),
  capBottom: shadeRgb(MISSED_RGB, -0.16),
  frontWall: shadeRgb(MISSED_RGB, -0.44),
  tailCap: '#4C5260',
};

export const HOLD_RIBBON_MISSED = '#525866';
export const WHITE_RGB: readonly [number, number, number] = [244, 242, 237];
export const DARK_RGB: readonly [number, number, number] = [7, 9, 12];
export const STAGE_DIM_RGB: readonly [number, number, number] = [4, 5, 8];
export const RED_RAIL_RGB: readonly [number, number, number] = [224, 90, 71];
export const CHORD_MISSED_RGB: readonly [number, number, number] = [82, 88, 102];

// Precomputed integer-step (0..255) RGBA string cache to eliminate per-frame string/parseInt GC churn.
const ALPHA_CACHE_SLOTS = 256;

function makeRgbaLut(r: number, g: number, b: number): string[] {
  const lut = new Array<string>(ALPHA_CACHE_SLOTS);
  const prefix = `rgba(${r},${g},${b},`;
  for (let i = 0; i < ALPHA_CACHE_SLOTS; i++) {
    lut[i] = `${prefix}${(i / 255).toFixed(3)})`;
  }
  return lut;
}

const LANE_RGBA_LUT: readonly string[][] = LANE_PALETTE.map((p) =>
  makeRgbaLut(p.rgb[0], p.rgb[1], p.rgb[2])
);
const WHITE_RGBA_LUT = makeRgbaLut(WHITE_RGB[0], WHITE_RGB[1], WHITE_RGB[2]);
const DARK_RGBA_LUT = makeRgbaLut(DARK_RGB[0], DARK_RGB[1], DARK_RGB[2]);
const STAGE_DIM_LUT = makeRgbaLut(STAGE_DIM_RGB[0], STAGE_DIM_RGB[1], STAGE_DIM_RGB[2]);
const RED_RAIL_LUT = makeRgbaLut(RED_RAIL_RGB[0], RED_RAIL_RGB[1], RED_RAIL_RGB[2]);
const CHORD_MISSED_LUT = makeRgbaLut(CHORD_MISSED_RGB[0], CHORD_MISSED_RGB[1], CHORD_MISSED_RGB[2]);

function alphaToIdx(alpha: number): number {
  if (alpha <= 0) return 0;
  if (alpha >= 1) return 255;
  return (alpha * 255 + 0.5) | 0;
}

export function laneRgba(lane: number, alpha: number): string {
  const lut = LANE_RGBA_LUT[lane] ?? WHITE_RGBA_LUT;
  return lut[alphaToIdx(alpha)];
}

export function whiteRgba(alpha: number): string {
  return WHITE_RGBA_LUT[alphaToIdx(alpha)];
}

export function darkRgba(alpha: number): string {
  return DARK_RGBA_LUT[alphaToIdx(alpha)];
}

export function stageDimRgba(alpha: number): string {
  return STAGE_DIM_LUT[alphaToIdx(alpha)];
}

export function redRailRgba(alpha: number): string {
  return RED_RAIL_LUT[alphaToIdx(alpha)];
}

export function chordMissedRgba(alpha: number): string {
  return CHORD_MISSED_LUT[alphaToIdx(alpha)];
}
