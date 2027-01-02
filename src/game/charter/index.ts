/** Audio-driven charting for a whole song: one shared beat grid, one engine per stem. */
import { analyse, Features, FPS, quickLoudness, SILENCE_RMS, SR, trackBeats } from './dsp';
import { Grid, SourceEvent, Strike, maxIn, median, percentile } from './common';
import { PROFILES, PitchedStem, Slot, attackAt, detectSlots, finishPitched } from './pitched';
import { chartDrums } from './drums';
import { cleanBassEvents } from './bass';
import { foldBassSlides } from './bassWitness';
import { guitarReleases } from './guitar';
import { attackShare, tidyGuitarEvents } from './guitarAttacks';
import { foldGuitarBends } from './guitarBends';
import { alignBeats, placeOnAttacks } from './timing';
import { gridLines, swingOf } from './feel';
import { calmLines } from './handRules';
import { Bars, CleanBeats, barsFromDownbeats, cleanBeats, patternBars } from './modelGrid';
import { enforceTwoThumbs } from '../twoThumbs';
import { SongBounds, analyseBounds, mixDown } from '../songBounds';
import { carveSilence, quietSpans } from '../edgeGate';
import { ChartNote, LANE_COUNT, SongSection, StemId } from '../types';
import type { BackingTracks } from '../../model/bundle';

export interface SongChartInput {
  /** Mono PCM at 22 050 Hz for every stem that has audio. */
  pcm: Partial<Record<StemId, Float32Array>>;
  events: Partial<Record<StemId, SourceEvent[]>>;
  /** Notes only the second transcriber heard: a witness for bass and guitar, never charted alone. */
  candidates?: { bass?: SourceEvent[]; guitar?: SourceEvent[] };
  bpm: number;
  /** The beat model's beat times. Empty = the model failed; absent = not supplied. */
  beats?: number[];
  downbeats: number[];
  duration: number;
  /** Backing PCM: never charted, but it counts as music when finding the start and end. */
  backing?: BackingTracks<Float32Array>;
  /**
   * Song structure (SCALE + SongFormer): calm sections keep fast runs short, and
   * it is a second witness for where the song starts and ends.
   */
  sections?: SongSection[];
  /** SongFormer's own `silence` spans, which fusing the two structure models can lose. */
  silences?: SongSection[];
  /** Only find the start and end (for tracks charted before that was measured). */
  measureOnly?: boolean;
}

export interface SongChartResult {
  /** Where the beat grid came from. */
  grid?: 'model' | 'audio';
  /** Where the off-beat 8th sits in the beat: 0.5 straight, about 0.67 shuffled. */
  swing?: number;
  /** Present for every stem that had audio (empty = the stem is effectively silent). */
  stems: Partial<Record<StemId, ChartNote[]>>;
  beats: number[];
  downbeats: number[];
  bpm: number;
  bounds: SongBounds;
}

const DRUM_BAND = { lo: 30, hi: 10000, pick: 2500 };

/** The usual distance from grid lines to the attack peaks beside them (s). */
function latency(flux: Float32Array, lines: readonly number[], every: number): number {
  const offsets: number[] = [];
  for (let i = 0; i < lines.length; i += every) {
    const c = Math.round(lines[i] * FPS);
    const p = maxIn(flux, c - 6, c + 6);
    if (p.v > 2) offsets.push(p.i / FPS - lines[i]);
  }
  return median(offsets);
}

/**
 * The beat grid with its 16th lines: bent to the song's swing, and with the
 * constant latency between the beats and the attack peaks removed.
 */
function onPeaks(
  flux: Float32Array,
  { beats, period }: CleanBeats,
  onsets: readonly number[],
): Grid & { swing: number } {
  // Feel comes first: a swung "and" is close enough to the straight one to be
  // taken for it below, and would drag the whole grid late.
  const swing = swingOf(onsets, beats);
  const lines = gridLines(beats, period, swing);
  // Beats and "ands".
  const shift = latency(flux, lines, 2);
  return { beats: beats.map((b) => b + shift), lines: lines.map((t) => t + shift), period, swing };
}

/** The clear attacks of a part, judged against its own loud ones. */
function clearPeaks(flux: Float32Array): number[] {
  const peaks: number[] = [];
  for (let i = 3; i + 3 < flux.length; i++) if (flux[i] > 0 && maxIn(flux, i - 3, i + 3).i === i) peaks.push(i);
  // Judged against this stem's own loud attacks: a fixed level can miss them all.
  const clear = percentile(peaks.map((i) => flux[i]), 0.95) * 0.35;
  return peaks.filter((i) => flux[i] >= clear);
}

/** Share (by strength) of the clear attacks that land on a grid's 16th lines. */
function gridFit(flux: Float32Array, { lines, period }: Grid): number {
  const reach = Math.min(0.035, period / 16);
  let on = 0;
  let all = 0;
  let line = 0;
  for (const i of clearPeaks(flux)) {
    const v = flux[i];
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
 * ...and this much less when its tempo is clearly the steadier one. A tracker
 * scores well by wobbling after the peaks, which no hand-made tempo map does:
 * with a wobbling grid the same riff lands on different lines every time.
 */
const STEADY_FIT_MARGIN = 0.08;
/** "Clearly steadier": at most this share of the other grid's wobble. */
const STEADIER = 0.6;

/** How much one beat's length differs from the next, typically, as a share of a beat. */
function wobble({ beats, period }: Grid): number {
  const changes: number[] = [];
  for (let i = 2; i < beats.length; i++) changes.push(Math.abs(beats[i] - 2 * beats[i - 1] + beats[i - 2]));
  return changes.length ? changes.reduce((sum, c) => sum + c, 0) / changes.length / period : 0;
}

/**
 * One grid for the whole song. The beat model's tempo map is used when it
 * explains the attacks about as well as tracking the audio does (it is far
 * better at knowing which attack is the beat); otherwise the audio is tracked.
 * A steadily playing guitar is the best clock on its own; otherwise every
 * audible stem contributes.
 */
function sharedGrid(
  features: Array<[StemId, Features]>,
  input: SongChartInput,
): Grid & { fromModel: boolean; swing: number } {
  // Feel is the whole band's: each part's clear attacks count, not only the clock's.
  const onsets = features.flatMap(([, f]) => clearPeaks(f.flux).filter((i) => f.rms[i] > SILENCE_RMS).map((i) => i / FPS));
  const guitar = features.find(([stem, f]) => stem === 'guitar' && f.activity > 0.35);
  if (guitar) features = [guitar];
  const n = Math.max(...features.map(([, f]) => f.flux.length));
  const flux = new Float32Array(n);
  for (const [stem, f] of features) {
    const weight = Math.sqrt(f.activity) * (stem === 'drums' ? 1.5 : 1);
    for (let i = 0; i < f.flux.length; i++) if (guitar || f.rms[i] > SILENCE_RMS) flux[i] += guitar ? f.flux[i] : weight * f.flux[i];
  }
  const failed = input.beats?.length === 0 && input.bpm === 120;
  const tracked = onPeaks(flux, trackBeats(flux, input.bpm, failed), onsets);
  const clean = input.beats?.length ? cleanBeats(input.beats, input.downbeats, n / FPS) : null;
  if (clean) {
    const model = onPeaks(flux, clean, onsets);
    const margin = wobble(model) <= wobble(tracked) * STEADIER ? STEADY_FIT_MARGIN : FIT_MARGIN;
    if (gridFit(flux, model) >= gridFit(flux, tracked) - margin) return { ...model, fromModel: true };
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

function toNotes(stem: StemId, strikes: Strike[], duration: number): ChartNote[] {
  const notes = strikes
    .filter((s) => s.t >= 0 && s.t < duration - 0.05)
    .flatMap((s, i) => {
      const len = Math.max(0, Math.min(s.len, duration - s.t - 0.05));
      return s.lanes.map((lane) => {
        const held = len > 0 && !s.tap?.includes(lane);
        return {
          id: `${stem}_a${i}_${lane}`,
          stem,
          spotTime: Number(s.t.toFixed(4)),
          lane,
          type: held ? ('hold' as const) : ('tap' as const),
          length: held ? Number(len.toFixed(4)) : 0,
        };
      });
    });
  return enforceTwoThumbs(notes);
}

export function chartSongFromAudio(input: SongChartInput, onStem?: (stem: StemId) => void): SongChartResult {
  const mix = mixDown([...Object.values(input.pcm), ...Object.values(input.backing ?? {})]);
  const sections = carveSilence(input.sections ?? [], input.silences);
  const bounds = analyseBounds(mix, SR, sections, input.duration);
  bounds.quiet = quietSpans(input.pcm, mix, SR, sections, bounds, input.duration);
  if (input.measureOnly) return { stems: {}, beats: [], downbeats: [], bpm: input.bpm, bounds };
  const stems: Partial<Record<StemId, ChartNote[]>> = {};
  const order: StemId[] = ['guitar', 'bass', 'drums', 'piano'];
  const levels = order.map((stem) => {
    const pcm = input.pcm[stem];
    if (pcm) stems[stem] = [];
    return { stem, loud: pcm ? quickLoudness(pcm) : 0 };
  });
  // A stem far quieter than the loudest one is bleed from the separation model.
  // The accompaniment is a separated part too, so it still sets that scale.
  const accompaniment = input.backing?.other ? quickLoudness(input.backing.other) : 0;
  const loudest = Math.max(accompaniment, ...levels.map((l) => l.loud));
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
  if (events.bass) events.bass = cleanBassEvents(events.bass, true);
  const bass = playing.find(([stem]) => stem === 'bass')?.[1];
  if (events.bass && bass) events.bass = foldBassSlides(events.bass, (t) => attackAt(bass, t, PROFILES.bass));
  const bassWitness = cleanBassEvents(input.candidates?.bass ?? []);
  // Guitar: a bend or vibrato written as several notes is one note again.
  const guitar = playing.find(([stem]) => stem === 'guitar')?.[1];
  // Only a hard pick stops a fold: a shaken string pulses like a soft one.
  const hard = { ...PROFILES.guitar, minAttack: PROFILES.guitar.ringStrength };
  const unbent = (list: SourceEvent[]) =>
    guitar ? foldGuitarBends(list, input.pcm.guitar!, (t) => attackAt(guitar, t, hard)) : list;
  if (events.guitar) events.guitar = unbent(events.guitar);
  let guitarWitness = unbent(input.candidates?.guitar ?? []);
  // Guitar: one pick attack is one note, however often it was written down.
  const share = guitar && attackShare(guitar, PROFILES.guitar.attackMix, events.guitar ?? []);
  if (share && events.guitar) events.guitar = tidyGuitarEvents(events.guitar, share);
  if (share) guitarWitness = tidyGuitarEvents(guitarWitness, share);
  // Guitar keeps every string the second model heard: that is how it reads a chord.
  const witnessFor = (stem: StemId) =>
    stem === 'bass' ? bassWitness : stem === 'guitar' ? guitarWitness : [];
  const detected = playing
    .filter(([stem]) => stem !== 'drums')
    .map(([stem, f]) => ({
      stem: stem as PitchedStem,
      f,
      slots: detectSlots(f, events[stem] ?? [], grid, PROFILES[stem as PitchedStem], witnessFor(stem)),
    }));
  // Bar position comes from the harmony of the leading instrument (guitar first).
  const lead = detected.find((d) => d.stem === 'guitar' && d.slots.some((s) => s.on)) ?? detected[0];
  // The model's downbeats say where the bars are; the harmony decides only
  // when they are missing or disagree with each other.
  const bars: Bars | null = barsFromDownbeats(grid.beats, grid.period, input.downbeats);
  const phase = bars ? bars.starts[0] % 4 : barPhase(grid.beats, lead?.slots ?? [], input.downbeats);
  const patterns = bars ? patternBars(bars, grid.lines.length) : undefined;
  const barTimes = bars ? bars.starts.map((i) => grid.lines[i]) : input.downbeats;
  const calm = calmLines(input.sections, grid.lines, barTimes, grid.period);

  // Charted on the grid, then each strike is moved onto the attack it stands for.
  const placed = new Map<StemId, { from: Strike[]; to: Strike[] }>();
  const place = (stem: StemId, strikes: Strike[]) => {
    let to = placeOnAttacks(strikes, input.pcm[stem]!, events[stem] ?? [], grid);
    // Guitar and bass: moving onto the attacks must not eat the room to let go.
    if (stem === 'guitar' || stem === 'bass') to = guitarReleases(to, grid.period);
    placed.set(stem, { from: strikes, to });
    stems[stem] = toNotes(stem, to, input.duration);
  };
  for (const d of detected) {
    place(d.stem, finishPitched(
      d.slots, d.f, input.pcm[d.stem]!, events[d.stem] ?? [], grid, PROFILES[d.stem], phase, LANE_COUNT, patterns, calm,
      witnessFor(d.stem),
    ));
  }
  const drums = playing.find(([stem]) => stem === 'drums');
  if (drums) {
    place('drums', chartDrums(
      input.pcm.drums!, drums[1], input.events.drums ?? [], grid, phase, LANE_COUNT, input.downbeats,
    ));
  }

  // Beat lines follow the clearest clocks first.
  const clocks = (['drums', 'guitar', 'bass', 'piano'] as const).flatMap((s) => placed.get(s) ?? []);
  const aligned = alignBeats(grid.beats, clocks);
  const beats = aligned.filter((b) => b >= 0 && b <= input.duration);
  const first = aligned.findIndex((b) => b >= 0);
  const downbeats = bars
    ? bars.starts.map((i) => aligned[i]).filter((b) => b >= 0 && b <= input.duration)
    : beats.filter((_, i) => (i + first - phase) % 4 === 0);
  return {
    stems, beats, downbeats, bpm: Number((60 / grid.period).toFixed(2)), bounds,
    grid: grid.fromModel ? 'model' : 'audio', swing: Number(grid.swing.toFixed(3)),
  };
}
