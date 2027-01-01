/**
 * Each stem's identity: the name of its zone on the stage and its colours.
 * Used by the stage, the road deck and the menus. Note colours are separate
 * (palette.ts) and never change with the stem.
 *
 *   drums  Back Riser     red-orange
 *   bass   Low-End Floor  violet
 *   guitar Amp Wall       warm amber
 *   piano  Key Rig        ice blue
 */
import type { StemId } from '../types';

export type Rgb = readonly [number, number, number];

export interface StemTheme {
  /** The part of the stage this stem owns. */
  zone: string;
  /** UI accent used by the HUD and results screen. */
  accent: string;
  glow: Rgb;
  spark: Rgb;
  line: Rgb;
  rail: Rgb;
  deck: readonly [string, string, string];
}

export const STEM_THEMES: Record<StemId, StemTheme> = {
  drums: {
    zone: 'Back Riser',
    accent: '#FF6B45',
    glow: [255, 82, 36],
    spark: [255, 160, 70],
    line: [255, 196, 170],
    rail: [255, 107, 69],
    deck: ['#1D100E', '#1A1212', '#110C0D'],
  },
  bass: {
    zone: 'Low-End Floor',
    accent: '#8B7CFF',
    glow: [105, 84, 255],
    spark: [170, 160, 255],
    line: [190, 186, 255],
    rail: [139, 124, 255],
    deck: ['#100F27', '#121128', '#0B0A19'],
  },
  guitar: {
    zone: 'Amp Wall',
    accent: '#FFB03A',
    glow: [255, 150, 40],
    spark: [255, 214, 120],
    line: [255, 224, 180],
    rail: [255, 176, 58],
    deck: ['#21131A', '#1B1417', '#120E11'],
  },
  piano: {
    zone: 'Key Rig',
    accent: '#A9CBE8',
    glow: [150, 205, 250],
    spark: [232, 242, 255],
    line: [220, 234, 250],
    rail: [169, 203, 232],
    deck: ['#141B25', '#151B24', '#0E1218'],
  },
};

export function rgba(c: Rgb, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}
