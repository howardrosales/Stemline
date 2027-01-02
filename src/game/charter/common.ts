/** Helpers shared by every instrument chart engine. */
import { FPS } from './dsp';

export interface SourceEvent {
  onset: number;
  offset?: number;
  pitch?: number;
  class?: number;
  velocity?: number;
  /** 2 = two transcription models found this note, 1 = only one did. */
  agree?: number;
  /** Guitar: a bend, slide or vibrato folded into one note (`guitarBends.ts`). */
  gesture?: boolean;
}

export interface Strike {
  /** seconds */
  t: number;
  /** Piano: when the key was struck (s). The note is timed to it, not to `t`. */
  at?: number;
  /** one entry = single note, several = chord / two-thumb hit */
  lanes: number[];
  /** hold length in seconds, 0 = tap */
  len: number;
  /** true when the stroke is a chord rather than a single note */
  chord: boolean;
  /** Piano and guitar: how many of the following strikes are tapped while this one is held. */
  over?: number;
  /** Piano and guitar: lanes of this strike that are only tapped while the other is held. */
  tap?: readonly number[];
  /** Guitar: a push held into its chord, shorter than other sustains. */
  push?: boolean;
}

export interface Grid {
  /** beat times (s) */
  beats: number[];
  /** 16th-note lines (s), four per beat */
  lines: number[];
  /** seconds per beat */
  period: number;
}

export function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

export function percentile(a: number[], p: number): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

export function maxIn(a: Float32Array, lo: number, hi: number): { v: number; i: number } {
  let v = 0;
  let idx = Math.max(0, lo);
  for (let i = Math.max(0, lo); i <= Math.min(a.length - 1, hi); i++) {
    if (a[i] > v) {
      v = a[i];
      idx = i;
    }
  }
  return { v, i: idx };
}

/** Running median, used as an adaptive onset threshold. */
export function localThreshold(novelty: Float32Array): Float32Array {
  const n = novelty.length;
  const out = new Float32Array(n);
  const half = Math.round(1.2 * FPS);
  const step = 8;
  for (let s = 0; s < n; s += step) {
    const win: number[] = [];
    for (let i = Math.max(0, s - half); i < Math.min(n, s + half); i += 2) win.push(novelty[i]);
    out.fill(median(win), s, Math.min(n, s + step));
  }
  return out;
}

export interface BarSlot {
  on: boolean;
}

/** Bars of equal length in grid lines. */
export interface PatternBars {
  starts: number[];
  length: number;
}

/**
 * Split a 16th-note slot list into bars: the given ones, or 4/4 bars starting on
 * beat `phase`.
 */
export function toBars<T>(slots: T[], phase: number, given?: PatternBars): T[][] {
  if (given) return given.starts.map((start) => slots.slice(start, start + given.length));
  const bars: T[][] = [];
  for (let start = phase * 4; start + 16 <= slots.length; start += 16) {
    bars.push(slots.slice(start, start + 16));
  }
  return bars;
}

/** Greedy clustering of bars whose similarity to a cluster's first bar exceeds `min`. */
export function clusterBars(count: number, usable: (i: number) => boolean, sim: (a: number, b: number) => number, min = 0.55): number[][] {
  const groups: number[][] = [];
  for (let i = 0; i < count; i++) {
    if (!usable(i)) continue;
    let best = -1;
    let score = min;
    for (let g = 0; g < groups.length; g++) {
      const s = sim(i, groups[g][0]);
      if (s > score) {
        score = s;
        best = g;
      }
    }
    if (best < 0) groups.push([i]);
    else groups[best].push(i);
  }
  return groups;
}
