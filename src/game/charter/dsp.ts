/** Small, dependency-free DSP used by the chart engines. Runs in browser, worker and Node. */

export const SR = 22050;
export const HOP = 256;
export const FPS = SR / HOP;

/** Swap pairs and twiddle factors for one FFT size, worked out once. */
interface FftPlan {
  /** Index pairs to swap for the bit-reversed order. */
  swaps: Uint32Array;
  /** Twiddles of every stage, back to back: a stage of `len` starts at `len / 2 - 1`. */
  wr: Float64Array;
  wi: Float64Array;
}

const plans = new Map<number, FftPlan>();

function plan(n: number): FftPlan {
  let made = plans.get(n);
  if (made) return made;
  const swaps: number[] = [];
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) swaps.push(i, j);
  }
  const wr = new Float64Array(Math.max(0, n - 1));
  const wi = new Float64Array(Math.max(0, n - 1));
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const stepR = Math.cos(ang);
    const stepI = Math.sin(ang);
    let cr = 1;
    let ci = 0;
    // Built by repeated multiplication, not cos/sin per step: saved charts were
    // made with these exact values.
    for (let k = 0, at = len / 2 - 1; k < len / 2; k++, at++) {
      wr[at] = cr;
      wi[at] = ci;
      const next = cr * stepR - ci * stepI;
      ci = cr * stepI + ci * stepR;
      cr = next;
    }
  }
  made = { swaps: Uint32Array.from(swaps), wr, wi };
  plans.set(n, made);
  return made;
}

/** In-place radix-2 FFT. The length must be a power of two. */
export function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  const { swaps, wr, wi } = plan(n);
  for (let s = 0; s < swaps.length; s += 2) {
    const i = swaps[s];
    const j = swaps[s + 1];
    const r = re[i];
    re[i] = re[j];
    re[j] = r;
    const m = im[i];
    im[i] = im[j];
    im[j] = m;
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      for (let a = i, b = i + half, w = half - 1; a < i + half; a++, b++, w++) {
        const cr = wr[w];
        const ci = wi[w];
        const br = re[b];
        const bi = im[b];
        const tr = br * cr - bi * ci;
        const ti = br * ci + bi * cr;
        const ar = re[a];
        const ai = im[a];
        re[b] = ar - tr;
        im[b] = ai - ti;
        re[a] = ar + tr;
        im[a] = ai + ti;
      }
    }
  }
}

export interface Features {
  /** Onset strength per frame (log spectral flux, normalised to ~unit std). */
  flux: Float32Array;
  /** High-band (2-8 kHz) flux: the click of the pick hitting the strings. */
  attack: Float32Array;
  /** Frame RMS. */
  rms: Float32Array;
  /** Loud reference level of the stem (95th percentile RMS of non-silent frames). */
  loud: number;
  /** Fraction of frames in which the instrument is actually playing (0..1). */
  activity: number;
}

/** Frames quieter than this (about -48 dBFS) are separation residue, not playing. */
export const SILENCE_RMS = 0.004;

export interface Band {
  /** Analysis range in Hz. */
  lo: number;
  hi: number;
  /** Lower edge of the "attack" (pick / finger / hammer) band in Hz. */
  pick: number;
}

export const FULL_BAND: Band = { lo: 70, hi: 8000, pick: 2000 };

/** 95th percentile of the frames that are not silent (robust for sparse stems). */
export function loudReference(rms: Float32Array): number {
  const sorted = Float32Array.from(rms.filter((v) => v > SILENCE_RMS)).sort();
  return sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
}

/**
 * Scale to unit standard deviation over the frames where the instrument is
 * actually playing, so intros and rests of any length don't shift thresholds.
 */
function normalise(a: Float32Array, active: Uint8Array): void {
  let n = 0;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < a.length; i++) {
    if (!active[i]) continue;
    n++;
    sum += a[i];
    sq += a[i] * a[i];
  }
  const std = Math.sqrt(Math.max(1e-9, sq / (n || 1) - (sum / (n || 1)) ** 2));
  for (let i = 0; i < a.length; i++) a[i] /= std;
}

/** Cheap pre-check so silent stems skip the spectral analysis entirely. */
export function quickLoudness(pcm: Float32Array): number {
  const rms = new Float32Array(Math.floor(pcm.length / 1024));
  for (let f = 0; f < rms.length; f++) {
    let e = 0;
    for (let i = f * 1024; i < (f + 1) * 1024; i++) e += pcm[i] * pcm[i];
    rms[f] = Math.sqrt(e / 1024);
  }
  return loudReference(rms);
}

/**
 * `sparse` ignores silent frames when choosing the loud reference, for stems
 * that only play now and then. Guitar keeps the plain 95th percentile.
 */
export function analyse(pcm: Float32Array, band: Band = FULL_BAND, sparse = true): Features {
  const N = 1024;
  const frames = Math.floor(pcm.length / HOP);
  const flux = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const attack = new Float32Array(frames);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const lo = Math.max(1, Math.round((band.lo * N) / SR));
  const hi = Math.min(N / 2 - 1, Math.round((band.hi * N) / SR));
  const pick = Math.round((band.pick * N) / SR);
  // Three spectra, reused: the two before this frame and the one being made.
  const hist = [new Float32Array(N / 2), new Float32Array(N / 2)];
  let mag = new Float32Array(N / 2);
  const re = new Float32Array(N);
  const im = new Float32Array(N);

  for (let f = 0; f < frames; f++) {
    // Frame centred on f * HOP so onset times need no window offset.
    const start = f * HOP - N / 2;
    // The part of the window inside the file; the rest is silence.
    const from = Math.max(0, -start);
    const to = Math.min(N, pcm.length - start);
    re.fill(0);
    im.fill(0);
    let e = 0;
    for (let i = from; i < to; i++) {
      const s = pcm[start + i];
      re[i] = s * win[i];
      e += s * s;
    }
    rms[f] = Math.sqrt(e / N);
    if (e === 0) {
      // Digital silence, common in separated stems: its spectrum is all zero.
      mag.fill(0);
    } else {
      fft(re, im);
      // Same value as Math.hypot for these sizes, several times faster.
      for (let k = lo; k < hi; k++) mag[k] = Math.log1p(10 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
    }
    const prev = hist[f % 2];
    let d = 0;
    let h = 0;
    for (let k = lo; k < hi; k++) {
      // Max-filter across neighbour bins suppresses vibrato / bends.
      let ref = prev[k - 1];
      if (prev[k] > ref) ref = prev[k];
      if (prev[k + 1] > ref) ref = prev[k + 1];
      if (mag[k] > ref) {
        d += mag[k] - ref;
        if (k >= pick) h += mag[k] - ref;
      }
    }
    flux[f] = f > 1 ? d : 0;
    attack[f] = f > 1 ? h : 0;
    hist[f % 2] = mag;
    mag = prev;
  }

  const loud = (sparse ? loudReference(rms) : Float32Array.from(rms).sort()[Math.floor(frames * 0.95)]) || 1e-6;
  const active = new Uint8Array(frames);
  let playing = 0;
  for (let i = 0; i < frames; i++) {
    active[i] = rms[i] > (sparse ? Math.max(SILENCE_RMS, loud * 0.3) : loud * 0.3) ? 1 : 0;
    playing += active[i];
  }
  normalise(flux, active);
  normalise(attack, active);
  return { flux, attack, rms, loud, activity: playing / (frames || 1) };
}

/**
 * Tempo + dynamic-programming beat tracking (Ellis 2007).
 * Unlike raw model beats this cannot flip between half/double time or leave holes
 * when the guitar rests.
 */
export function trackBeats(flux: Float32Array, bpmHint: number, unknown = false): { beats: number[]; period: number } {
  const n = flux.length;
  let hint = bpmHint > 30 && bpmHint < 300 ? bpmHint : 120;
  while (hint > 170) hint /= 2;
  while (hint < 70) hint *= 2;

  const ac = (lag: number) => {
    const l = Math.floor(lag);
    const frac = lag - l;
    let s = 0;
    for (let i = 0; i + l + 1 < n; i++) s += flux[i] * (flux[i + l] * (1 - frac) + flux[i + l + 1] * frac);
    return s / (n - l);
  };
  let period = (60 * FPS) / hint;
  let best = -Infinity;
  // With no beat model the hint is only a default: search the whole range,
  // leaning gently towards everyday tempos.
  const [from, to] = unknown ? [70, 170] : [hint * 0.85, hint * 1.15];
  for (let bpm = from; bpm <= to; bpm += 0.1) {
    const p = (60 * FPS) / bpm;
    let score = ac(p) + ac(2 * p) + ac(4 * p) + 0.5 * ac(p / 2);
    if (unknown) score *= Math.exp(-0.5 * (Math.log2(bpm / hint) / 0.9) ** 2);
    if (score > best) {
      best = score;
      period = p;
    }
  }

  const score = new Float32Array(n);
  const back = new Int32Array(n).fill(-1);
  const tight = 300;
  for (let i = 0; i < n; i++) {
    let bestPrev = 0;
    let arg = -1;
    for (let j = Math.max(0, Math.round(i - period * 1.4)); j <= i - period * 0.7; j++) {
      const v = score[j] - tight * Math.log((i - j) / period) ** 2;
      if (arg < 0 || v > bestPrev) {
        bestPrev = v;
        arg = j;
      }
    }
    score[i] = flux[i] + (arg >= 0 ? bestPrev : 0);
    back[i] = arg;
  }
  let end = n - 1;
  for (let i = Math.max(0, Math.round(n - period)); i < n; i++) if (score[i] > score[end]) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i]) beats.push(i / FPS);
  beats.reverse();
  const p = period / FPS;
  while (beats.length && beats[0] - p > 0) beats.unshift(beats[0] - p);
  while (beats.length && beats[beats.length - 1] + p < n / FPS) beats.push(beats[beats.length - 1] + p);
  return { beats, period: p };
}
