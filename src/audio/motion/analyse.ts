/**
 * Turns a part's audio into a loudness curve and a list of hits. Pure maths, no
 * Web Audio, so it can be tested. Runs once per stem, never per frame.
 */
import type { StemId } from '../../game/types';
import type { SynthEvent } from '../../model/bundle';
import { MOTION_LEVEL_HZ, StemMotionTrack } from '../../model/stemMotion';

/** Loudness windows per second while listening. */
export const ANALYSIS_HZ = 100;

interface Feel {
  /** Seconds to rise and to fall. */
  attack: number;
  release: number;
  /** Windows averaged before looking for hits; low notes need longer ones. */
  smooth: number;
  /** Closest two hits can be, in seconds. */
  gap: number;
}

export const FEELS: Record<StemId, Feel> = {
  drums: { attack: 0.004, release: 0.09, smooth: 1, gap: 0.095 },
  bass: { attack: 0.09, release: 0.5, smooth: 4, gap: 0.2 },
  guitar: { attack: 0.03, release: 0.4, smooth: 3, gap: 0.15 },
  piano: { attack: 0.015, release: 0.8, smooth: 2, gap: 0.13 },
};

/** A stem quieter than this throughout is treated as empty. */
const SILENT_RMS = 0.003;
/** How much louder (0..1 of the stem's own range) a moment must get to be a hit. */
const MIN_RISE = 0.09;

const EMPTY = (): StemMotionTrack => ({
  level: new Uint8Array(0),
  times: new Float32Array(0),
  power: new Float32Array(0),
});

/**
 * Mean square of windows `from` to `to`, written into `out`. Split by window
 * range so a long stem can be read a little at a time. Every second sample is
 * plenty for loudness.
 */
export function meanSquares(
  channels: readonly Float32Array[],
  sampleRate: number,
  out: Float32Array,
  from: number,
  to: number
): void {
  const size = sampleRate / ANALYSIS_HZ;
  const end = Math.min(to, out.length);
  for (let w = from; w < end; w++) {
    const a = Math.floor(w * size);
    let sum = 0;
    let n = 0;
    for (const data of channels) {
      const b = Math.min(data.length, Math.floor((w + 1) * size));
      for (let i = a; i < b; i += 2) {
        sum += data[i] * data[i];
        n++;
      }
    }
    out[w] = n ? sum / n : 0;
  }
}

/** Builds the track from loudness windows at ANALYSIS_HZ (linear amplitude). */
export function trackFromEnvelope(amplitude: Float32Array, stem: StemId): StemMotionTrack {
  const count = amplitude.length;
  if (count === 0) return EMPTY();

  // The stem's own loud moments set the scale, so a quiet mix still moves.
  const sorted = Float32Array.from(amplitude).sort();
  const reference = sorted[Math.floor((count - 1) * 0.97)] || sorted[count - 1];
  if (reference < SILENT_RMS) return EMPTY();

  const env = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const v = Math.min(1, amplitude[i] / reference);
    // Separator bleed and hiss stay still.
    env[i] = v < 0.06 ? 0 : v;
  }

  const feel = FEELS[stem];
  return {
    level: shapeLevel(env, feel),
    ...findHits(env, feel),
  };
}

/** Attack/release follower, thinned to MOTION_LEVEL_HZ. */
function shapeLevel(env: Float32Array, feel: Feel): Uint8Array {
  const step = ANALYSIS_HZ / MOTION_LEVEL_HZ;
  const dt = 1 / ANALYSIS_HZ;
  const rise = 1 - Math.exp(-dt / feel.attack);
  const fall = 1 - Math.exp(-dt / feel.release);
  const level = new Uint8Array(Math.ceil(env.length / step));
  let v = 0;
  for (let i = 0; i < env.length; i++) {
    v += (env[i] - v) * (env[i] > v ? rise : fall);
    if (i % step === 0) level[i / step] = Math.round(v * 255);
  }
  return level;
}

function findHits(env: Float32Array, feel: Feel): Pick<StemMotionTrack, 'times' | 'power'> {
  const count = env.length;
  // Trailing average, so a low note's own wave is not heard as many hits.
  const soft = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    sum += env[i];
    if (i >= feel.smooth) sum -= env[i - feel.smooth];
    soft[i] = sum / feel.smooth;
  }

  const rise = new Float32Array(count);
  const running = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) {
    rise[i] = Math.max(0, soft[i] - (i >= 2 ? soft[i - 2] : 0));
    running[i + 1] = running[i] + rise[i];
  }

  const times: number[] = [];
  const power: number[] = [];
  const reach = Math.round(ANALYSIS_HZ * 0.4);
  const gap = Math.round(feel.gap * ANALYSIS_HZ);
  let last = -gap;
  for (let i = 0; i < count; i++) {
    const r = rise[i];
    if (r < MIN_RISE || i - last < gap) continue;
    const a = Math.max(0, i - reach);
    const b = Math.min(count, i + reach);
    // Has to stand out from what is going on around it.
    if (r < ((running[b] - running[a]) / (b - a)) * 1.6) continue;
    let peak = true;
    for (let j = Math.max(0, i - 3); j <= Math.min(count - 1, i + 3); j++) {
      if (rise[j] > r || (j < i && rise[j] === r)) peak = false;
    }
    if (!peak) continue;
    let top = 0;
    for (let j = i; j < Math.min(count, i + feel.smooth + 5); j++) top = Math.max(top, env[j]);
    // The rise shows up at the end of its window: the sound began at the start.
    times.push(Math.max(0, (i - 0.5) / ANALYSIS_HZ));
    power.push(Math.min(1, top * 0.75 + r * 0.5));
    last = i;
  }
  return { times: Float32Array.from(times), power: Float32Array.from(power) };
}

/** How each synth drum reads next to the others. */
const DRUM_WEIGHT: Record<NonNullable<SynthEvent['drumKind']>, number> = {
  kick: 1,
  snare: 0.95,
  tom: 0.8,
  clap: 0.6,
  hat: 0.28,
};

/** The built-in demo songs are synthesised, so their events are the music. */
export function trackFromEvents(events: readonly SynthEvent[], stem: StemId): StemMotionTrack {
  const own = events.filter((e) => e.stem === stem).sort((a, b) => a.time - b.time);
  if (own.length === 0) return EMPTY();

  let end = 0;
  let loudest = 0;
  for (const e of own) {
    end = Math.max(end, e.time + e.duration + 1);
    loudest = Math.max(loudest, e.gain);
  }

  const env = new Float32Array(Math.ceil(end * ANALYSIS_HZ));
  const times: number[] = [];
  const power: number[] = [];
  const gap = FEELS[stem].gap;
  for (const e of own) {
    const weight = e.drumKind ? DRUM_WEIGHT[e.drumKind] : Math.min(1, e.gain / loudest);
    const first = Math.max(0, Math.round(e.time * ANALYSIS_HZ));
    const length = Math.max(1, Math.round(e.duration * ANALYSIS_HZ));
    for (let i = 0; i < length && first + i < env.length; i++) {
      // Drums die away at once; held notes sag a little.
      const decay = e.drumKind ? 1 - i / length : 1 - 0.35 * (i / length);
      env[first + i] = Math.max(env[first + i], weight * decay);
    }
    // Notes struck together are one hit.
    const last = times.length - 1;
    if (last >= 0 && e.time - times[last] < gap) power[last] = Math.max(power[last], weight);
    else {
      times.push(Math.max(0, e.time));
      power.push(weight);
    }
  }

  return {
    level: shapeLevel(env, FEELS[stem]),
    times: Float32Array.from(times),
    power: Float32Array.from(power),
  };
}
