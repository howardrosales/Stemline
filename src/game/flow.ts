/**
 * Section flow: the highway leans in for a chorus and eases off for a bridge.
 *
 * A multiplier on top of the player's scroll speed (which stays the baseline).
 * It is visual only: note times, judging, scores and records never change.
 *
 *   - It follows the song structure (SongFormer), never chance.
 *   - A rise is eased in over the bar BEFORE the section, so it lands on the
 *     downbeat like a build-up. A fall starts on the downbeat.
 *   - Without usable sections it follows how busy the chart is, in 8-bar blocks.
 */
import { HighwaySong, SongSection, SPATIAL_STEM_ORDER } from './types';

export interface FlowKeys {
  /** Ascending song times (s). */
  times: number[];
  /** Speed multiplier at each of those times; eased in between. */
  values: number[];
}

/** A moment worth telling the player about: the highway is about to speed up. */
export interface FlowCue {
  time: number;
  label: string;
}

export interface Flow extends FlowKeys {
  cues: FlowCue[];
}

export const NO_FLOW: Flow = { times: [], values: [], cues: [] };

/** How much a chorus adds, per tier. Harder charts lean in a little further. */
const AMOUNT: Record<1 | 2 | 3, number> = { 1: 0.1, 2: 0.13, 3: 0.16 };

/** Share of the chorus amount each section gets. */
const WEIGHT: Record<SongSection['label'], number> = {
  chorus: 1,
  inst: 0.6,
  'pre-chorus': 0.45,
  verse: 0,
  bridge: -0.5,
  intro: -0.5,
  outro: -0.4,
  silence: 0,
};
/** The last chorus of a song gets this much on top. */
const FINAL_CHORUS_BONUS = 0.2;

const LABELS: Partial<Record<SongSection['label'], string>> = {
  chorus: 'Chorus',
  inst: 'Instrumental',
  'pre-chorus': 'Build-up',
};

interface Block {
  start: number;
  weight: number;
  label: string;
}

function barSeconds(song: HighwaySong): number {
  return (4 * 60) / Math.max(50, Math.min(220, song.bpm || 120));
}

function sectionBlocks(song: HighwaySong): Block[] {
  const sections = [...song.sections]
    .filter((s) => Number.isFinite(s.start) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  let lastChorus = -1;
  let choruses = 0;
  for (const s of sections) {
    // A pause inside the song keeps the speed it had.
    if (s.label === 'silence') continue;
    const prev = blocks[blocks.length - 1];
    const weight = WEIGHT[s.label] ?? 0;
    if (prev && prev.weight === weight) continue;
    blocks.push({ start: s.start, weight, label: LABELS[s.label] ?? '' });
    if (s.label === 'chorus') {
      lastChorus = blocks.length - 1;
      choruses += 1;
    }
  }
  if (choruses > 1 && lastChorus >= 0) {
    blocks[lastChorus] = {
      ...blocks[lastChorus],
      weight: 1 + FINAL_CHORUS_BONUS,
      label: 'Final chorus',
    };
  }
  return blocks;
}

/** For songs with no structure: busy 8-bar stretches lean in, thin ones ease off. */
function densityBlocks(song: HighwaySong): Block[] {
  const span = barSeconds(song) * 8;
  const count = Math.ceil(song.duration / span);
  if (count < 3) return [];
  const notes = new Array<number>(count).fill(0);
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const n of song.stems[stem]) {
      const i = Math.floor(n.spotTime / span);
      if (i >= 0 && i < count) notes[i] += 1;
    }
  }
  const sorted = notes.filter((n) => n > 0).sort((a, b) => a - b);
  const mid = sorted[sorted.length >> 1] ?? 0;
  if (!mid) return [];
  return notes.map((n, i) => {
    const weight = n >= mid * 1.25 ? 0.8 : n > 0 && n <= mid * 0.6 ? -0.4 : 0;
    return { start: i * span, weight, label: weight > 0 ? 'Peak' : '' };
  });
}

function nearestDownbeat(downbeats: readonly number[], t: number, reach: number): number {
  let best = t;
  let dist = reach;
  for (const d of downbeats) {
    const away = Math.abs(d - t);
    if (away < dist) {
      dist = away;
      best = d;
    }
  }
  return best;
}

export function buildFlow(song: HighwaySong): Flow {
  const bar = barSeconds(song);
  let blocks = sectionBlocks(song);
  if (new Set(blocks.map((b) => b.weight)).size < 2) blocks = densityBlocks(song);
  if (blocks.length === 0) return NO_FLOW;

  // Sections shorter than two bars would only make the highway twitch.
  const steady: Block[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const end = blocks[i + 1]?.start ?? song.duration;
    if (end - blocks[i].start < bar * 2 && steady.length > 0) continue;
    const prev = steady[steady.length - 1];
    if (prev && prev.weight === blocks[i].weight) continue;
    steady.push(blocks[i]);
  }

  const amount = AMOUNT[song.tier ?? 1];
  const value = (weight: number) => Number((1 + weight * amount).toFixed(3));
  const times: number[] = [0];
  const values: number[] = [value(steady[0]?.weight ?? 0)];
  const cues: FlowCue[] = [];
  const rampSec = Math.max(1.5, Math.min(3, bar));

  for (let i = 1; i < steady.length; i++) {
    const at = nearestDownbeat(song.downbeats, steady[i].start, bar * 0.6);
    const from = values[values.length - 1];
    const to = value(steady[i].weight);
    if (to === from) continue;
    const rising = to > from;
    const last = times[times.length - 1];
    const a = Math.max(last, rising ? at - rampSec : at);
    const b = Math.max(a + 0.8, rising ? at : at + rampSec);
    times.push(a, b);
    values.push(from, to);
    if (to - from >= 0.04 && steady[i].label) cues.push({ time: a, label: steady[i].label });
  }

  return { times, values, cues };
}

const cache = new WeakMap<HighwaySong, Flow>();

export function flowFor(song: HighwaySong): Flow {
  let flow = cache.get(song);
  if (!flow) {
    flow = buildFlow(song);
    cache.set(song, flow);
  }
  return flow;
}

/** The speed multiplier at `t`. 1 when there is no flow. */
export function flowAt(flow: FlowKeys | null | undefined, t: number): number {
  if (!flow || flow.times.length === 0) return 1;
  const { times, values } = flow;
  if (t <= times[0]) return values[0];
  let lo = 0;
  let hi = times.length - 1;
  if (t >= times[hi]) return values[hi];
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = times[hi] - times[lo];
  if (span <= 0) return values[hi];
  const x = (t - times[lo]) / span;
  return values[lo] + (values[hi] - values[lo]) * x * x * (3 - 2 * x);
}
