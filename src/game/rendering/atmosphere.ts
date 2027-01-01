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
  deck: readonly [string, string, string];
}

export const STEM_THEMES: Record<StemId, StemTheme> = {
  drums: {
    zone: 'Back Riser',
    accent: '#FF6B45',
    glow: [255, 82, 36],
    spark: [255, 160, 70],
    line: [255, 196, 170],
    deck: ['#1D1F23', '#191B1E', '#111215'],
  },
  bass: {
    zone: 'Low-End Floor',
    accent: '#8B7CFF',
    glow: [105, 84, 255],
    spark: [170, 160, 255],
    line: [190, 186, 255],
    deck: ['#100F20', '#0E0D1D', '#0A0915'],
  },
  guitar: {
    zone: 'Amp Wall',
    accent: '#FFB03A',
    glow: [255, 150, 40],
    spark: [255, 214, 120],
    line: [255, 224, 180],
    deck: ['#2B1A11', '#231610', '#170F0B'],
  },
  piano: {
    zone: 'Key Rig',
    accent: '#A9CBE8',
    glow: [150, 205, 250],
    spark: [232, 242, 255],
    line: [220, 234, 250],
    deck: ['#0E1522', '#0C121D', '#080C13'],
  },
};

export function rgba(c: Rgb, a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}
