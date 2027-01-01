/**
 * Notes in intros and outros must come from an instrument that is really playing.
 *
 * `songBounds.ts` asks "is there any sound the song could be made of?" of the whole
 * mix, so talking, applause, rain or a crowd count as the song, and the separation
 * model's bleed or residue in an instrument stem then turns into notes. This asks,
 * per charted stem, at both ends of the song only:
 *
 *   level   the stem is not just a faint trace of its own loud playing,
 *   share   it is a real part of what is heard, not bleed under something louder,
 *   shape   it has attacks (drums) or attacks / pitched sound (the rest).
 *
 * The result is a list of spans per stem where notes are not allowed. It only ever
 * takes notes away, and never in the body of the song.
 */
import { peakiness } from './songBounds';
import type { SongSection, StemId } from './types';

export type Span = [number, number];
export type QuietSpans = Partial<Record<StemId, Span[]>>;

const FRAME_SEC = 0.01;
const STEP_SEC = 0.1;
/** Half of the window judged around each step (s). */
const REACH_SEC = 0.2;
const ABS_FLOOR = 0.0015;
/** Below this share of the stem's own loud level there is nothing to play (-28 dB). */
const MIN_LEVEL = 0.04;
/** Below this share of the whole mix it is separation bleed (-20 dB). */
const MIN_SHARE = 0.1;
const PITCHED = 0.35;

/** The edges are looked at even when the structure models name no intro or outro. */
const MIN_INTRO_SEC = 8;
const MIN_OUTRO_SEC = 12;
/** And never further in than this, whatever they say. */
const MAX_INTRO_SHARE = 0.35;
const MAX_OUTRO_SHARE = 0.6;

/** The stretches at both ends of the song where notes need proof. */
export function edgeWindows(
  sections: readonly SongSection[],
  bounds: { start: number; end: number },
  duration: number
): { intro: number; outro: number } {
  const sorted = [...sections].sort((a, b) => a.start - b.start);
  let intro = 0;
  for (const s of sorted) {
    if ((s.label !== 'intro' && s.label !== 'silence') || s.start > intro + 1.5) break;
    intro = Math.max(intro, s.end);
  }
  let outro = duration;
  for (const s of [...sorted].reverse()) {
    if ((s.label !== 'outro' && s.label !== 'silence') || s.end < outro - 1.5) break;
    outro = Math.min(outro, s.start);
  }
  return {
    intro: Math.min(duration * MAX_INTRO_SHARE, Math.max(intro, bounds.start, MIN_INTRO_SEC)),
    outro: Math.max(duration * MAX_OUTRO_SHARE, Math.min(outro, bounds.end, duration - MIN_OUTRO_SEC)),
  };
}

interface Envelope {
  /** Mean square of each 10 ms frame, and its RMS. */
  power: Float32Array;
  level: Float32Array;
}

function envelope(pcm: Float32Array, hop: number): Envelope {
  const frames = Math.floor(pcm.length / hop);
  const power = new Float32Array(frames);
  const level = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += pcm[i] * pcm[i];
    power[f] = sum / hop;
    level[f] = Math.sqrt(power[f]);
  }
  return { power, level };
}

/** The stem's own loud level: 90th percentile of its audible quarter seconds. */
function loudLevel({ power }: Envelope): number {
  const heard: number[] = [];
  for (let from = 0; from + 25 <= power.length; from += 25) {
    let sum = 0;
    for (let f = from; f < from + 25; f++) sum += power[f];
    const rms = Math.sqrt(sum / 25);
    if (rms > ABS_FLOOR) heard.push(rms);
  }
  heard.sort((a, b) => a - b);
  return heard.length ? heard[Math.floor(heard.length * 0.9)] : 0;
}

function playing(
  stem: StemId,
  env: Envelope,
  mix: Envelope,
  ref: number,
  k: number,
  pitched: (frame: number) => boolean
): boolean {
  const t = k * STEP_SEC;
  const from = Math.max(0, Math.round((t - REACH_SEC) / FRAME_SEC));
  const to = Math.min(env.level.length, Math.round((t + REACH_SEC) / FRAME_SEC));
  if (to <= from) return false;
  let power = 0;
  let mixPower = 0;
  let peak = 0;
  let mixPeak = 0;
  for (let f = from; f < to; f++) {
    power += env.power[f];
    mixPower += mix.power[f] ?? 0;
    peak = Math.max(peak, env.level[f]);
    mixPeak = Math.max(mixPeak, mix.level[f] ?? 0);
  }
  const rms = Math.sqrt(power / (to - from));
  if (peak <= ABS_FLOOR * 2 || peak < MIN_LEVEL * ref) return false;
  const share = Math.max(mixPower > 0 ? Math.sqrt(power / mixPower) : 0, mixPeak > 0 ? peak / mixPeak : 0);
  if (share < MIN_SHARE) return false;

  const median = Array.from(env.level.subarray(from, to)).sort((a, b) => a - b)[(to - from) >> 1];
  if (stem === 'drums') {
    // Sticks and skins rise and fall. A cymbal wash that carries the mix is still the kit.
    return peak > 2 * median || (share >= 0.5 && rms >= 0.7 * ref);
  }
  if (peak > 2.8 * median) return true;
  // Analysis frames start on the steps themselves, so neighbours share them.
  return pitched(k - 1) || pitched(k) || pitched(k + 1);
}

/** Is there a note-like tone in the frame starting at step `frame`? Remembered. */
function toneFinder(pcm: Float32Array, sampleRate: number, lowestHz: number): (frame: number) => boolean {
  const seen = new Map<number, boolean>();
  return (frame) => {
    let value = seen.get(frame);
    if (value === undefined) {
      const from = Math.max(0, Math.round(frame * STEP_SEC * sampleRate));
      value = peakiness(pcm, from, sampleRate, lowestHz) > PITCHED;
      seen.set(frame, value);
    }
    return value;
  };
}

/** Where, at either end of the song, each stem has nothing to play. */
export function quietSpans(
  pcm: Partial<Record<StemId, Float32Array>>,
  mix: Float32Array,
  sampleRate: number,
  sections: readonly SongSection[],
  bounds: { start: number; end: number },
  duration: number
): QuietSpans {
  const hop = Math.max(1, Math.round(sampleRate * FRAME_SEC));
  const { intro, outro } = edgeWindows(sections, bounds, duration);
  const whole = envelope(mix, hop);
  const out: QuietSpans = {};
  for (const stem of Object.keys(pcm) as StemId[]) {
    const audio = pcm[stem];
    if (!audio) continue;
    const env = envelope(audio, hop);
    const ref = loudLevel(env);
    const pitched = toneFinder(audio, sampleRate, stem === 'bass' ? 35 : 90);
    const spans: Span[] = [];
    const steps = Math.ceil(duration / STEP_SEC);
    for (let k = 0; k <= steps; k++) {
      const t = k * STEP_SEC;
      if (t > intro && t < outro) continue;
      if (ref > 0 && playing(stem, env, whole, ref, k, pitched)) continue;
      const from = Number(Math.max(0, t - STEP_SEC / 2).toFixed(2));
      const to = Number((t + STEP_SEC / 2).toFixed(2));
      const last = spans[spans.length - 1];
      if (last && from <= last[1] + 0.001) last[1] = to;
      else spans.push([from, to]);
    }
    if (spans.length) out[stem] = spans;
  }
  return out;
}

/** True when a note of this stem may not sit at `t`. */
export function inQuiet(quiet: QuietSpans | undefined, stem: StemId, t: number): boolean {
  return Boolean(quiet?.[stem]?.some(([from, to]) => t >= from && t < to));
}

/**
 * Puts the silence SongFormer heard back into the section list. Older Kaggle
 * scripts lose it when the two structure models are fused. Only used to judge
 * where the song starts and ends.
 */
export function carveSilence(
  sections: readonly SongSection[],
  silences: readonly SongSection[] = []
): SongSection[] {
  if (!silences.length) return [...sections];
  let rest = [...sections];
  for (const quiet of silences) {
    rest = rest.flatMap((s) => {
      if (s.label === 'silence' || quiet.end <= s.start || quiet.start >= s.end) return [s];
      return [
        ...(quiet.start - s.start > 0.25 ? [{ ...s, end: quiet.start }] : []),
        ...(s.end - quiet.end > 0.25 ? [{ ...s, start: quiet.end }] : []),
      ];
    });
  }
  return [...rest, ...silences].sort((a, b) => a.start - b.start);
}
