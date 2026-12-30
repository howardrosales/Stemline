/** Audio-driven charting for a whole song: one shared beat grid, one engine per stem. */
import { analyse, Features, FPS, quickLoudness, SILENCE_RMS, SR, trackBeats } from './dsp';
import { Grid, SourceEvent, Strike, maxIn, median, percentile } from './common';
import { PROFILES, PitchedStem, Slot, detectSlots, finishPitched } from './pitched';
import { chartDrums } from './drums';
import { cleanBassEvents } from './bass';
import { alignOtherEvents, cleanOtherEvents } from './other';
import { alignBeats, placeOnAttacks } from './timing';
import { Bars, CleanBeats, barsFromDownbeats, cleanBeats, patternBars } from './modelGrid';
import { enforceTwoThumbs } from '../twoThumbs';
import { SongBounds, analyseBounds, mixDown } from '../songBounds';
import type { ChartNote, LaneCount, SongSection, StemId } from '../types';

export interface SongChartInput {
  /** Mono PCM at 22 050 Hz for every stem that has audio. */
  pcm: Partial<Record<StemId, Float32Array>>;
  events: Partial<Record<StemId, SourceEvent[]>>;
  bpm: number;
  /** The beat model's beat times. Empty = the model failed; absent = not supplied. */
  beats?: number[];
  downbeats: number[];
  duration: number;
  laneCount: LaneCount;
  /** Stems the transcriber ran on (or judged silent): no events there means no notes. */
  transcribed?: StemId[];
  /** Vocals PCM: never charted, but it counts as music when finding the start and end. */
  backing?: Float32Array;
  /** SongFormer structure, a second witness for where the song starts and ends. */
  sections?: SongSection[];
  /** Only find the start and end (for tracks charted before that was measured). */
  measureOnly?: boolean;
}

export interface SongChartResult {
  /** Where the beat grid came from. */
  grid?: 'model' | 'audio';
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

/** Remove the constant latency between a grid's beats and the attack peaks. */
function onPeaks(flux: Float32Array, { beats, period }: CleanBeats): Grid {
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

/** Share (by strength) of the clear attacks that land on a grid's 16th lines. */
function gridFit(flux: Float32Array, { lines, period }: Grid): number {
  const peaks: number[] = [];
  for (let i = 3; i + 3 < flux.length; i++) if (flux[i] > 0 && maxIn(flux, i - 3, i + 3).i === i) peaks.push(i);
  // Judged against this stem's own loud attacks: a fixed level can miss them all.
  const clear = percentile(peaks.map((i) => flux[i]), 0.95) * 0.35;
  const reach = Math.min(0.035, period / 16);
  let on = 0;
  let all = 0;
  let line = 0;
  for (const i of peaks) {
    const v = flux[i];
    if (v < clear) continue;
    const t = i / FPS;
    while (line + 1 < lines.length && Math.abs(lines[line + 1] - t) <= Math.abs(lines[line] - t)) line++;
    all += v;
    if (Math.abs(lines[line] - t) <= reach) on += v;
  }
  return all ? on / all : 0;
}

/** The model's grid may explain this much less of the audio and still be used. */
const FIT_MARGIN = 0.05;

/**
 * One grid for the whole song. The beat model's tempo map is used when it
 * explains the attacks about as well as tracking the audio does (it is far
 * better at knowing which attack is the beat); otherwise the audio is tracked.
 * A steadily playing guitar is the best clock on its own; otherwise every
 * audible stem contributes.
 */
function sharedGrid(features: Array<[StemId, Features]>, input: SongChartInput): Grid & { fromModel: boolean } {
  const guitar = features.find(([stem, f]) => stem === 'guitar' && f.activity > 0.35);
  if (guitar) features = [guitar];
  const n = Math.max(...features.map(([, f]) => f.flux.length));
  const flux = new Float32Array(n);
  for (const [stem, f] of features) {
    const weight = Math.sqrt(f.activity) * (stem === 'drums' ? 1.5 : 1);
    for (let i = 0; i < f.flux.length; i++) if (guitar || f.rms[i] > SILENCE_RMS) flux[i] += guitar ? f.flux[i] : weight * f.flux[i];
  }
  const failed = input.beats?.length === 0 && input.bpm === 120;
  const tracked = onPeaks(flux, trackBeats(flux, input.bpm, failed));
  const clean = input.beats?.length ? cleanBeats(input.beats, input.downbeats, n / FPS) : null;
  if (clean) {
    const model = onPeaks(flux, clean);
    if (gridFit(flux, model) >= gridFit(flux, tracked) - FIT_MARGIN) return { ...model, fromModel: true };
  }
  return { ...tracked, fromModel: false };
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

  const grid = sharedGrid(playing, input);
  const events: SongChartInput['events'] = { ...input.events };
  if (events.bass) events.bass = cleanBassEvents(events.bass);
  if (events.other) events.other = cleanOtherEvents(events.other);
  // Notes are read with the transcriber's constant lag taken out; timing below
  // still asks for the onsets as they were heard.
  const heardOther = events.other;
  if (events.other) events.other = alignOtherEvents(events.other, grid.lines, grid.period);
  // "Other" is what is left of the mix. When the transcriber heard nothing in it,
  // what the stem still holds is bleed, and charting it would invent notes.
  const unplayed = (stem: StemId) => stem === 'other' && !events.other?.length && input.transcribed?.includes('other');
  const detected = playing
    .filter(([stem]) => stem !== 'drums' && !unplayed(stem))
    .map(([stem, f]) => ({
      stem: stem as PitchedStem,
      f,
      slots: detectSlots(f, events[stem] ?? [], grid, PROFILES[stem as PitchedStem]),
    }));
  // Bar position comes from the harmony of the leading instrument (guitar first).
  const lead = detected.find((d) => d.stem === 'guitar' && d.slots.some((s) => s.on)) ?? detected[0];
  // The model's downbeats say where the bars are; the harmony decides only
  // when they are missing or disagree with each other.
  const bars: Bars | null = barsFromDownbeats(grid.beats, grid.period, input.downbeats);
  const phase = bars ? bars.starts[0] % 4 : barPhase(grid.beats, lead?.slots ?? [], input.downbeats);
  const patterns = bars ? patternBars(bars, grid.lines.length) : undefined;

  // Charted on the grid, then each strike is moved onto the attack it stands for.
  const placed = new Map<StemId, { from: Strike[]; to: Strike[] }>();
  const place = (stem: StemId, strikes: Strike[]) => {
    const soft = stem !== 'drums' && Boolean(PROFILES[stem as PitchedStem].requireEvent);
    const onsets = stem === 'other' ? heardOther : events[stem];
    const to = placeOnAttacks(strikes, input.pcm[stem]!, onsets ?? [], grid, soft);
    placed.set(stem, { from: strikes, to });
    stems[stem] = toNotes(stem, to, input.duration, input.laneCount);
  };
  for (const d of detected) {
    place(d.stem, finishPitched(
      d.slots, d.f, input.pcm[d.stem]!, events[d.stem] ?? [], grid, PROFILES[d.stem], phase, input.laneCount, patterns,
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
  const downbeats = bars
    ? bars.starts.map((i) => aligned[i]).filter((b) => b >= 0 && b <= input.duration)
    : beats.filter((_, i) => (i + first - phase) % 4 === 0);
  return {
    stems, beats, downbeats, bpm: Number((60 / grid.period).toFixed(2)), bounds,
    grid: grid.fromModel ? 'model' : 'audio',
  };
}
