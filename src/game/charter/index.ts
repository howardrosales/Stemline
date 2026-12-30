/** Audio-driven charting for a whole song: one shared beat grid, one engine per stem. */
import { analyse, Features, FPS, quickLoudness, SILENCE_RMS, SR, trackBeats } from './dsp';
import { Grid, SourceEvent, Strike, maxIn, median } from './common';
import { PROFILES, PitchedStem, Slot, detectSlots, finishPitched } from './pitched';
import { chartDrums } from './drums';
import { alignBeats, placeOnAttacks } from './timing';
import { enforceTwoThumbs } from '../twoThumbs';
import { SongBounds, analyseBounds, mixDown } from '../songBounds';
import type { ChartNote, LaneCount, SongSection, StemId } from '../types';

export interface SongChartInput {
  /** Mono PCM at 22 050 Hz for every stem that has audio. */
  pcm: Partial<Record<StemId, Float32Array>>;
  events: Partial<Record<StemId, SourceEvent[]>>;
  bpm: number;
  downbeats: number[];
  duration: number;
  laneCount: LaneCount;
  /** Vocals PCM: never charted, but it counts as music when finding the start and end. */
  backing?: Float32Array;
  /** SongFormer structure, a second witness for where the song starts and ends. */
  sections?: SongSection[];
  /** Only find the start and end (for tracks charted before that was measured). */
  measureOnly?: boolean;
}

export interface SongChartResult {
  /** Present for every stem that had audio (empty = the stem is effectively silent). */
  stems: Partial<Record<StemId, ChartNote[]>>;
  beats: number[];
  downbeats: number[];
  bpm: number;
  bounds: SongBounds;
}

const DRUM_BAND = { lo: 30, hi: 10000, pick: 2500 };

function sixteenths(beats: number[], period: number): number[] {
  const out: number[] = [];
  for (let b = 0; b < beats.length; b++) {
    const span = b + 1 < beats.length ? beats[b + 1] - beats[b] : period;
    for (let k = 0; k < 4; k++) out.push(beats[b] + (span * k) / 4);
  }
  return out;
}

/**
 * One grid for the whole song. A steadily playing guitar is the best clock on its
 * own; otherwise every audible stem contributes.
 */
function sharedGrid(features: Array<[StemId, Features]>, bpm: number): Grid {
  const guitar = features.find(([stem, f]) => stem === 'guitar' && f.activity > 0.35);
  if (guitar) features = [guitar];
  const n = Math.max(...features.map(([, f]) => f.flux.length));
  const flux = new Float32Array(n);
  for (const [stem, f] of features) {
    const weight = Math.sqrt(f.activity) * (stem === 'drums' ? 1.5 : 1);
    for (let i = 0; i < f.flux.length; i++) if (guitar || f.rms[i] > SILENCE_RMS) flux[i] += guitar ? f.flux[i] : weight * f.flux[i];
  }
  const { beats, period } = trackBeats(flux, bpm);
  // Remove the constant latency between the beat tracker and the attack peaks.
  const lines = sixteenths(beats, period);
  const offsets: number[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const c = Math.round(lines[i] * FPS);
    const p = maxIn(flux, c - 6, c + 6);
    if (p.v > 2) offsets.push(p.i / FPS - lines[i]);
  }
  const shift = median(offsets);
  return { beats: beats.map((b) => b + shift), lines: lines.map((t) => t + shift), period };
}

/** Which of the four beats starts the bar. */
function barPhase(beats: number[], slots: Slot[], downbeats: number[]): number {
  const votes = [0, 0, 0, 0];
  let prevRoot = -1;
  for (const s of slots) {
    if (!s.on) continue;
    if (s.i % 4 === 0) {
      const beat = s.i / 4;
      if (s.root >= 0 && s.root % 12 !== prevRoot) votes[beat % 4] += 1;
      votes[beat % 4] += Math.min(3, s.strength) * 0.1;
    }
    if (s.root >= 0) prevRoot = s.root % 12;
  }
  for (const d of downbeats) {
    let best = 0;
    for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i] - d) < Math.abs(beats[best] - d)) best = i;
    votes[best % 4] += 0.25;
  }
  return votes.indexOf(Math.max(...votes));
}

function toNotes(stem: StemId, strikes: Strike[], duration: number, laneCount: LaneCount): ChartNote[] {
  const notes = strikes
    .filter((s) => s.t >= 0 && s.t < duration - 0.05)
    .flatMap((s, i) => {
      const len = Math.max(0, Math.min(s.len, duration - s.t - 0.05));
      return s.lanes.map((lane) => ({
        id: `${stem}_a${i}_${lane}`,
        stem,
        spotTime: Number(s.t.toFixed(4)),
        lane,
        type: len > 0 ? ('hold' as const) : ('tap' as const),
        length: Number(len.toFixed(4)),
        ...(s.chord ? { chordId: `${stem}_c${i}` } : {}),
      }));
    });
  return enforceTwoThumbs(notes, laneCount);
}

export function chartSongFromAudio(input: SongChartInput, onStem?: (stem: StemId) => void): SongChartResult {
  const bounds = analyseBounds(
    mixDown([...Object.values(input.pcm), input.backing]),
    SR,
    input.sections ?? [],
    input.duration,
  );
  if (input.measureOnly) return { stems: {}, beats: [], downbeats: [], bpm: input.bpm, bounds };
  const stems: Partial<Record<StemId, ChartNote[]>> = {};
  const order: StemId[] = ['guitar', 'bass', 'drums', 'piano', 'other'];
  const levels = order.map((stem) => {
    const pcm = input.pcm[stem];
    if (pcm) stems[stem] = [];
    return { stem, loud: pcm ? quickLoudness(pcm) : 0 };
  });
  // A stem far quieter than the loudest one is bleed from the separation model.
  const loudest = Math.max(0, ...levels.map((l) => l.loud));
  const playing: Array<[StemId, Features]> = [];
  for (const { stem, loud } of levels) {
    if (loud <= Math.max(SILENCE_RMS * 1.5, loudest * 0.05)) continue;
    onStem?.(stem);
    const band = stem === 'drums' ? DRUM_BAND : PROFILES[stem as PitchedStem].band;
    playing.push([stem, analyse(input.pcm[stem]!, band, stem !== 'guitar')]);
  }
  if (!playing.length) return { stems, beats: [], downbeats: [], bpm: input.bpm, bounds };

  const grid = sharedGrid(playing, input.bpm);
  const detected = playing
    .filter(([stem]) => stem !== 'drums')
    .map(([stem, f]) => ({
      stem: stem as PitchedStem,
      f,
      slots: detectSlots(f, input.events[stem] ?? [], grid, PROFILES[stem as PitchedStem]),
    }));
  // Bar position comes from the harmony of the leading instrument (guitar first).
  const lead = detected.find((d) => d.stem === 'guitar' && d.slots.some((s) => s.on)) ?? detected[0];
  const phase = barPhase(grid.beats, lead?.slots ?? [], input.downbeats);

  // Charted on the grid, then each strike is moved onto the attack it stands for.
  const placed = new Map<StemId, { from: Strike[]; to: Strike[] }>();
  const place = (stem: StemId, strikes: Strike[]) => {
    const soft = stem !== 'drums' && Boolean(PROFILES[stem as PitchedStem].requireEvent);
    const to = placeOnAttacks(strikes, input.pcm[stem]!, input.events[stem] ?? [], grid, soft);
    placed.set(stem, { from: strikes, to });
    stems[stem] = toNotes(stem, to, input.duration, input.laneCount);
  };
  for (const d of detected) {
    place(d.stem, finishPitched(
      d.slots, d.f, input.pcm[d.stem]!, input.events[d.stem] ?? [], grid, PROFILES[d.stem], phase, input.laneCount,
    ));
  }
  const drums = playing.find(([stem]) => stem === 'drums');
  if (drums) {
    place('drums', chartDrums(
      input.pcm.drums!, drums[1], input.events.drums ?? [], grid, phase, input.laneCount, input.downbeats,
    ));
  }

  // Beat lines follow the clearest clocks first.
  const clocks = (['drums', 'guitar', 'bass', 'piano', 'other'] as const).flatMap((s) => placed.get(s) ?? []);
  const aligned = alignBeats(grid.beats, clocks);
  const beats = aligned.filter((b) => b >= 0 && b <= input.duration);
  const first = aligned.findIndex((b) => b >= 0);
  const downbeats = beats.filter((_, i) => (i + first - phase) % 4 === 0);
  return { stems, beats, downbeats, bpm: Number((60 / grid.period).toFixed(2)), bounds };
}
