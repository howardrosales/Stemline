/**
 * Do two places in a stem sound the same? A riff that comes round again is
 * played the same way, but the transcriber reads each copy on its own and slips
 * differently each time. Only the audio can tell such a slip (same sound,
 * different note written) from a real variation (different sound).
 */
import { SR, fft } from './dsp';

const N = 4096;
/** Skip the pick noise at the front of the note (s). */
const SKIP_SEC = 0.015;
/** Shorter than this cannot tell two semitones apart (s). */
const MIN_SEC = 0.09;
/** Semitones compared: low E of a dropped guitar up to four octaves above. */
const LOW = 36;
const HIGH = 96;
/** At least this alike (cosine) to count as the same playing. */
export const SAME_SOUND = 0.9;

/** Energy per semitone over `sec` seconds from `t`, unit length. */
function printAt(pcm: Float32Array, t: number, sec: number): Float32Array {
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const start = Math.round((t + SKIP_SEC) * SR);
  const n = Math.min(N, Math.round(sec * SR));
  for (let i = 0; i < n; i++) re[i] = (pcm[start + i] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(re, im);
  const out = new Float32Array(HIGH - LOW + 1);
  for (let k = 1; k < N / 2; k++) {
    const midi = Math.round(69 + 12 * Math.log2((k * SR) / N / 440));
    if (midi >= LOW && midi <= HIGH) out[midi - LOW] += Math.hypot(re[k], im[k]);
  }
  // Square root, so the upper harmonics (where semitones are clearest) count.
  let norm = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.sqrt(out[i]);
    norm += out[i] * out[i];
  }
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/**
 * 0..1: how alike the stem sounds for `sec` seconds after two moments. Each
 * moment is analysed once, however often it is compared.
 */
export function soundComparer(pcm: Float32Array, sec: number): (a: number, b: number) => number {
  const length = Math.max(MIN_SEC, Math.min(sec, N / SR));
  const seen = new Map<number, Float32Array>();
  const print = (t: number): Float32Array => {
    let p = seen.get(t);
    if (!p) seen.set(t, (p = printAt(pcm, t, length)));
    return p;
  };
  return (a, b) => {
    const x = print(a);
    const y = print(b);
    let dot = 0;
    for (let i = 0; i < x.length; i++) dot += x[i] * y[i];
    return dot;
  };
}
