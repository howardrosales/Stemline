/**
 * Where the music really starts and ends inside a file.
 *
 * Uploads often carry lead-in noise (hiss, room tone, rain, a needle drop) and a
 * long tail of nothing. The stems inherit both, and the chart engines could turn
 * them into notes. This finds the musical region from two witnesses:
 *
 *   SongFormer  its `silence` sections say where it heard no song. Inside one,
 *               the audio has to be much more convincing to count.
 *   the audio   the mix of every stem (vocals included): level against the
 *               song's own loud parts, pitched content, and drum-like hits.
 *               Steady, shapeless noise is none of those.
 *
 * It leans toward keeping: a quiet piano or pad intro is pitched, so it stays.
 * Pure data, so it runs in the chart worker and in tests.
 */
import { fft } from './charter/dsp';
import { inQuiet, QuietSpans } from './edgeGate';
import { ChartNote, HighwaySong, SongSection, SPATIAL_STEM_ORDER, StemId } from './types';

export interface SongBounds {
  /** Detector version, so saved tracks are measured again when the rules change. */
  v: number;
  /** Seconds where the song starts. 0 = from the top. */
  start: number;
  /** Seconds where the last audible music ends. */
  end: number;
  /** Intro and outro stretches where a stem is not really playing (`edgeGate.ts`). */
  quiet?: QuietSpans;
}

export const BOUNDS_VERSION = 2;

/** Breathing room after the last sound before the run is closed. */
export const END_TAIL_SEC = 2.5;
/** Time after the last note before the run may close. */
const AFTER_LAST_NOTE_SEC = 2;
/** Cutting less than this is not worth changing how a song ends. */
const MIN_SKIP_SEC = 4;

const FRAME_SEC = 0.01;
const BLOCK_FRAMES = 25; // 250 ms
const ABS_FLOOR = 0.0015;
const FFT_SIZE = 2048;

interface Gate {
  /** Level (share of the song's loud parts) for hits and pitched sound. */
  level: number;
  /** Level for quiet but clearly pitched sound. */
  soft: number;
}

const START_GATE: Gate = { level: 0.12, soft: 0.025 };
const START_GATE_STRICT: Gate = { level: 0.22, soft: 0.1 };
const END_GATE: Gate = { level: 0.06, soft: 0.02 };
const END_GATE_STRICT: Gate = { level: 0.2, soft: 0.08 };

interface Block {
  rms: number;
  peak: number;
  median: number;
  peakFrame: number;
}

/** Adds every stem (and the vocals) into one signal. */
export function mixDown(parts: ReadonlyArray<Float32Array | undefined>): Float32Array {
  const present = parts.filter((p): p is Float32Array => Boolean(p));
  const mix = new Float32Array(present.reduce((n, p) => Math.max(n, p.length), 0));
  for (const part of present) for (let i = 0; i < part.length; i++) mix[i] += part[i];
  return mix;
}

/** End of the `silence` SongFormer heard before the song, or 0. */
function leadingSilenceEnd(sections: readonly SongSection[]): number {
  let end = 0;
  for (const s of [...sections].sort((a, b) => a.start - b.start)) {
    if (s.label !== 'silence' || s.start > end + 1) break;
    end = s.end;
  }
  return end;
}

/** Start of the `silence` SongFormer heard after the song, or null. */
export function trailingSilenceStart(
  sections: readonly SongSection[],
  duration: number
): number | null {
  let start: number | null = null;
  let edge = duration;
  for (const s of [...sections].sort((a, b) => b.start - a.start)) {
    if (s.label !== 'silence' || s.end < edge - 1.5) break;
    start = s.start;
    edge = s.start;
  }
  return start;
}

/** Share of the spectrum that stands out as narrow peaks: high for notes, low for any noise. */
export function peakiness(pcm: Float32Array, from: number, sampleRate: number, lowestHz = 90): number {
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));
    re[i] = (pcm[from + i] ?? 0) * w;
  }
  fft(re, im);
  // 90 Hz upward by default: mains hum is pitched too, and is not music.
  const lo = Math.ceil((lowestHz * FFT_SIZE) / sampleRate);
  const hi = Math.min(FFT_SIZE / 2 - 1, Math.floor((5000 * FFT_SIZE) / sampleRate));
  const power = new Float32Array(hi + 17);
  for (let k = Math.max(0, lo - 16); k < power.length; k++) power[k] = re[k] * re[k] + im[k] * im[k];
  let total = 0;
  let peaks = 0;
  for (let k = lo; k <= hi; k++) {
    total += power[k];
    // A peak stands 6x above the median of its neighbourhood. Counting the
    // neighbours that far below it says the same as sorting them, much faster.
    const first = Math.max(0, k - 16);
    const half = (k + 16 - first + 1) >> 1;
    let below = 0;
    for (let j = first; j <= k + 16; j++) if (6 * power[j] < power[k]) below++;
    if (below > half) peaks += power[k];
  }
  return total > 0 ? peaks / total : 0;
}

/** At least three hits at a steady spacing: a count of drums, not a stray click. */
function steadyPulse(times: number[]): boolean {
  for (let i = 0; i + 2 < times.length; i++) {
    const a = times[i + 1] - times[i];
    const b = times[i + 2] - times[i + 1];
    if (a >= 0.3 && a <= 1.6 && Math.abs(a - b) <= a * 0.12) return true;
  }
  return false;
}

export function analyseBounds(
  mix: Float32Array,
  sampleRate: number,
  sections: readonly SongSection[],
  duration: number
): SongBounds {
  const whole: SongBounds = { v: BOUNDS_VERSION, start: 0, end: duration };
  const hop = Math.max(1, Math.round(sampleRate * FRAME_SEC));
  const frames = Math.floor(mix.length / hop);
  const env = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += mix[i] * mix[i];
    env[f] = Math.sqrt(sum / hop);
  }

  const blocks: Block[] = [];
  for (let from = 0; from + BLOCK_FRAMES <= frames; from += BLOCK_FRAMES) {
    const slice = env.subarray(from, from + BLOCK_FRAMES);
    let square = 0;
    let peak = 0;
    let peakFrame = from;
    for (let i = 0; i < slice.length; i++) {
      square += slice[i] * slice[i];
      if (slice[i] > peak) {
        peak = slice[i];
        peakFrame = from + i;
      }
    }
    const sorted = Array.from(slice).sort((a, b) => a - b);
    blocks.push({ rms: Math.sqrt(square / slice.length), peak, median: sorted[sorted.length >> 1], peakFrame });
  }

  const heard = blocks.map((b) => b.rms).filter((v) => v > ABS_FLOOR).sort((a, b) => a - b);
  if (heard.length < 8) return whole;
  const ref = heard[Math.floor(heard.length * 0.9)];
  const blockSec = (BLOCK_FRAMES * hop) / sampleRate;

  const pitched = new Map<number, boolean>();
  const isPitched = (i: number): boolean => {
    let value = pitched.get(i);
    if (value === undefined) {
      const from = i * BLOCK_FRAMES * hop;
      const span = BLOCK_FRAMES * hop;
      value =
        peakiness(mix, from, sampleRate) > 0.4 ||
        peakiness(mix, from + Math.max(0, span - FFT_SIZE), sampleRate) > 0.4;
      pitched.set(i, value);
    }
    return value;
  };

  const isHit = (b: Block, gate: Gate): boolean =>
    b.peak > gate.level * ref && b.peak > ABS_FLOOR * 2 && b.peak > 2.8 * b.median;

  const musical = (i: number, gate: Gate): boolean => {
    const b = blocks[i];
    if (b.peak <= ABS_FLOOR) return false;
    // Anything this loud is part of the song, noisy or not.
    if (b.rms > 0.4 * ref) return true;
    if (isHit(b, gate)) return true;
    return b.rms > Math.max(ABS_FLOOR, gate.soft * ref) && isPitched(i);
  };

  // --- Start: the first musical block that is followed by more music ---
  // SongFormer's boundaries are good to about half a second.
  const silentUntil = leadingSilenceEnd(sections) - 0.5;
  const startGate = (i: number) => (i * blockSec < silentUntil ? START_GATE_STRICT : START_GATE);
  let startBlock = -1;
  for (let i = 0; i < blocks.length; i++) {
    if (!musical(i, startGate(i))) continue;
    let count = 0;
    for (let k = i; k < Math.min(blocks.length, i + 8); k++) if (musical(k, startGate(k))) count++;
    if (count >= 5) {
      startBlock = i;
      break;
    }
    const hits: number[] = [];
    for (let k = i; k < Math.min(blocks.length, i + 16); k++) {
      if (!isHit(blocks[k], startGate(k))) continue;
      const t = blocks[k].peakFrame * FRAME_SEC;
      if (!hits.length || t - hits[hits.length - 1] > 0.2) hits.push(t);
    }
    if (steadyPulse(hits)) {
      startBlock = i;
      break;
    }
  }

  let start = 0;
  if (startBlock > 0) {
    // Narrow the block down to the frame where the sound rises out of the noise.
    const from = (startBlock - 1) * BLOCK_FRAMES;
    const before = Array.from(env.subarray(0, from)).sort((a, b) => a - b);
    const noise = before.length ? before[before.length >> 1] : 0;
    const threshold = Math.min(blocks[startBlock].peak * 0.8, Math.max(0.05 * ref, noise * 2.2));
    let frame = startBlock * BLOCK_FRAMES;
    for (let f = from; f < (startBlock + 1) * BLOCK_FRAMES; f++) {
      if (env[f] > threshold) {
        frame = f;
        break;
      }
    }
    start = (frame * hop) / sampleRate - 0.05;
    // A blink of lead-in is not worth acting on; a huge one means we misread the song.
    if (start < 0.4 || start > duration * 0.4) start = 0;
  }

  // --- End: the last musical block that is not a lone click ---
  const silentFrom = trailingSilenceStart(sections, duration);
  const endGate = (i: number) =>
    silentFrom !== null && i * blockSec > silentFrom + 0.75 ? END_GATE_STRICT : END_GATE;
  let end = duration;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (!musical(i, endGate(i))) continue;
    let count = 0;
    for (let k = Math.max(0, i - 3); k <= i; k++) if (musical(k, endGate(k))) count++;
    if (count >= 2) {
      end = Math.min(duration, (i + 1) * blockSec);
      break;
    }
  }
  if (end > duration - 1 || end < duration * 0.5) end = duration;

  return { v: BOUNDS_VERSION, start: Number(start.toFixed(3)), end: Number(end.toFixed(3)) };
}

/** A gate that would take more of the chart than this has misread the audio. */
const MAX_QUIET_SHARE = 0.6;

/**
 * Stores the bounds on the song and drops notes that do not belong at its edges.
 *
 * First the notes whose own stem is not playing there (`quiet`). Then whatever
 * is left in the noise before `start` or after `end`; that cut is not believed
 * if it would throw away a quarter of the chart, but it no longer takes the
 * first one down with it.
 */
export function applyBounds(song: HighwaySong, bounds: SongBounds): HighwaySong {
  const ids = Object.keys(song.stems) as StemId[];
  const count = (stems: HighwaySong['stems']) => ids.reduce((n, id) => n + stems[id].length, 0);
  const keep = (stems: HighwaySong['stems'], wanted: (n: ChartNote, stem: StemId) => boolean) => {
    const out = {} as HighwaySong['stems'];
    for (const stem of ids) {
      const notes = stems[stem];
      const kept = notes.filter((n) => wanted(n, stem));
      out[stem] = kept.length === notes.length ? notes : kept;
    }
    return out;
  };

  const total = count(song.stems);
  let quiet = bounds.quiet;
  let stems = keep(song.stems, (n, stem) => !inQuiet(quiet, stem, n.spotTime));
  if (total - count(stems) > total * MAX_QUIET_SHARE) {
    quiet = undefined;
    stems = song.stems;
  }

  const from = bounds.start > 0 ? bounds.start - 0.15 : -Infinity;
  const to = bounds.end < song.duration ? bounds.end + 0.5 : Infinity;
  const inside = keep(stems, (n) => n.spotTime >= from && n.spotTime <= to);
  const believed = count(stems) - count(inside) <= count(stems) * 0.25;
  if (believed) {
    stems = inside;
    // A sustain may not ring on into the noise after the song.
    for (const stem of ids) {
      if (!stems[stem].some((n) => n.spotTime + n.length > to)) continue;
      stems[stem] = stems[stem].map((n) => {
        if (n.spotTime + n.length <= to) return n;
        const length = Number(Math.max(0, to - n.spotTime).toFixed(4));
        return length >= 0.25 ? { ...n, length } : { ...n, length: 0, type: 'tap' as const };
      });
    }
  }

  const stored: SongBounds = {
    v: bounds.v,
    start: believed ? bounds.start : 0,
    end: believed ? bounds.end : song.duration,
    ...(quiet ? { quiet } : {}),
  };
  const changed = ids.some((id) => stems[id] !== song.stems[id]);
  return { ...song, stems: changed ? stems : song.stems, bounds: stored };
}

const finishCache = new WeakMap<HighwaySong, number>();

/**
 * The moment a run is over. Usually the end of the file; earlier when only
 * silence is left after the music and the last note.
 */
export function finishTime(song: HighwaySong): number {
  let finish = finishCache.get(song);
  if (finish !== undefined) return finish;
  let lastNote = 0;
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const note of song.stems[stem]) lastNote = Math.max(lastNote, note.spotTime + note.length);
  }
  // Not measured (yet): SongFormer's closing silence is still a good witness.
  const musicEnd =
    song.bounds?.end ?? trailingSilenceStart(song.sections, song.duration) ?? song.duration;
  const candidate = Math.max(musicEnd + END_TAIL_SEC, lastNote + AFTER_LAST_NOTE_SEC);
  finish = song.duration - candidate >= MIN_SKIP_SEC ? candidate : song.duration;
  finishCache.set(song, finish);
  return finish;
}
