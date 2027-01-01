/**
 * Micro-timing: the 16th-note grid decides WHICH notes exist; the audio decides
 * exactly WHEN they happen.
 *
 * A tracked grid drifts a few tens of milliseconds around the real playing
 * (frame resolution, swing, a band that pushes or lays back). With a 35 ms
 * Pocket window that drift is audible: a tap on the sound reads Early or Late.
 * So each strike is moved onto the attack heard next to its grid line:
 *
 *   1. a sharp rise in the stem's waveform near the line, preferring one the
 *      transcription also reports;
 *   2. otherwise the transcription's own onset;
 *   3. otherwise the grid line, unchanged.
 *
 * Soft-attack parts (pads, strings) swell instead of striking, so for them the
 * transcription is asked first.
 *
 * A strike with `at` (piano) already knows when its key went down. The audio is
 * searched around that time instead of around the grid line.
 *
 * Nothing is added, removed or re-laned, and a strike never moves further than
 * MAX_SHIFT_SEC or past its neighbour.
 */
import { SR } from './dsp';
import { Grid, SourceEvent, Strike } from './common';

/** Envelope step: 32 samples, about 1.5 ms. */
const STEP = 32;
const RATE = SR / STEP;
/** Furthest a strike may move from its grid line. */
export const MAX_SHIFT_SEC = 0.045;
/**
 * A strike that carries its own key time (piano) may sit this far from its grid
 * line: loose playing is followed. Bar lines are read with the same slack.
 */
export const MAX_STRUCK_SHIFT_SEC = 0.07;
/** How far the audio attack may be from that key time (s). */
const STRUCK_REACH_SEC = 0.03;
/** Loose strikes are not squeezed closer together than this (s). */
const MIN_STRUCK_GAP_SEC = 0.11;
/** Furthest a drawn beat line may move to stay under its notes. */
const MAX_BEAT_SHIFT_SEC = 0.025;

export interface AttackEnvelope {
  e: Float32Array;
  /** Rises that never reach this are residue, not attacks. */
  floor: number;
}

/** Fine-resolution loudness, weighted towards the transient at the front of a note. */
export function attackEnvelope(pcm: Float32Array): AttackEnvelope {
  const n = Math.floor(pcm.length / STEP);
  const e = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let k = i * STEP; k < (i + 1) * STEP; k++) {
      const x = pcm[k];
      sum += Math.abs(x - prev) + 0.3 * Math.abs(x);
      prev = x;
    }
    e[i] = sum / STEP;
  }
  const sample: number[] = [];
  for (let i = 0; i < n; i += 16) if (e[i] > 1e-4) sample.push(e[i]);
  sample.sort((a, b) => a - b);
  return { e, floor: (sample[Math.floor(sample.length * 0.95)] ?? 0) * 0.08 };
}

function mean(a: Float32Array, lo: number, hi: number): number {
  let s = 0;
  for (let i = lo; i < hi; i++) s += a[i];
  return s / (hi - lo);
}

/**
 * Time the clearest attack within `reach` of `t` begins, or null when nothing
 * there is sharp enough to trust. `hint` is a transcribed onset, if any.
 */
export function findAttack(env: AttackEnvelope, t: number, reach: number, hint: number | null): number | null {
  const { e } = env;
  const centre = Math.round(t * RATE);
  const span = Math.round(reach * RATE);
  const lo = Math.max(20, centre - span);
  const hi = Math.min(e.length - 24, centre + span);
  let best = 0;
  let at = -1;
  for (let i = lo; i <= hi; i++) {
    const rise = mean(e, i, i + 6) - mean(e, i - 10, i - 1);
    if (rise <= 0) continue;
    // Nearer the grid line, and nearer a transcribed onset, is more likely this note.
    let weight = 1 - 0.4 * (Math.abs(i - centre) / (span || 1));
    if (hint !== null && Math.abs(i / RATE - hint) > 0.025) weight *= 0.7;
    if (rise * weight > best) {
      best = rise * weight;
      at = i;
    }
  }
  if (at < 0) return null;
  let peak = 0;
  for (let i = at; i < at + 20; i++) peak = Math.max(peak, e[i]);
  const base = mean(e, at - 20, at - 4);
  if (peak < base * 1.6 || peak < env.floor) return null;
  // The note starts where the rise leaves the floor, not where it is steepest.
  const start = base + 0.25 * (peak - base);
  let j = at - 6;
  while (j < at + 14 && e[j] < start) j++;
  return j / RATE;
}

/** Sorted onsets; the one closest to `t` within `reach`, or null. */
function nearest(onsets: number[], t: number, reach: number): number | null {
  let lo = 0;
  let hi = onsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (onsets[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  let best: number | null = null;
  for (const c of [onsets[lo - 1], onsets[lo]]) {
    if (c === undefined || Math.abs(c - t) > reach) continue;
    if (best === null || Math.abs(c - t) < Math.abs(best - t)) best = c;
  }
  return best;
}

/** Moves each strike (given on grid lines) onto the attack it stands for. */
export function placeOnAttacks(
  strikes: Strike[],
  pcm: Float32Array,
  events: SourceEvent[],
  grid: Grid,
): Strike[] {
  if (!strikes.length) return strikes;
  const env = attackEnvelope(pcm);
  const onsets = events.map((e) => e.onset).filter(Number.isFinite).sort((a, b) => a - b);
  const sixteenth = grid.period / 4;
  // Never more than half way to the next grid line, so order cannot change.
  const reach = Math.min(MAX_SHIFT_SEC, sixteenth * 0.45);

  const times = strikes.map((s) => {
    if (s.at !== undefined) {
      const heard = findAttack(env, s.at, STRUCK_REACH_SEC, s.at) ?? s.at;
      const near = Math.max(s.at - STRUCK_REACH_SEC, Math.min(s.at + STRUCK_REACH_SEC, heard));
      return Math.max(0, Math.max(s.t - MAX_STRUCK_SHIFT_SEC, Math.min(s.t + MAX_STRUCK_SHIFT_SEC, near)));
    }
    const hint = nearest(onsets, s.t, reach + 0.01);
    const found = findAttack(env, s.t, reach, hint) ?? hint ?? s.t;
    return Math.max(0, Math.max(s.t - reach, Math.min(s.t + reach, found)));
  });
  // Two strikes squeezed together would be harder than the music: keep the grid.
  // Going back to the grid can crowd the neighbour, so loose strikes are
  // checked until nothing moves.
  for (let moved = true; moved; ) {
    moved = false;
    for (let i = 1; i < times.length; i++) {
      const loose = strikes[i].at !== undefined;
      const floor = loose
        ? Math.min(strikes[i].t - strikes[i - 1].t, Math.max(sixteenth * 0.6, MIN_STRUCK_GAP_SEC))
        : sixteenth * 0.6;
      if (times[i] - times[i - 1] >= floor - 1e-9) continue;
      if (loose && (times[i] !== strikes[i].t || times[i - 1] !== strikes[i - 1].t)) moved = true;
      times[i] = strikes[i].t;
      times[i - 1] = strikes[i - 1].t;
    }
  }

  return strikes.map((s, i) => {
    let len = s.len;
    if (len > 0) {
      // A sustain keeps its release point, and still clears the next note.
      len = s.t + s.len - times[i];
      // Struck ahead of its line: the key was released that much sooner too.
      if (s.at !== undefined) len = Math.min(len, s.len);
      // Notes tapped by the other thumb do not end a sustain; the one after them does.
      const after = i + 1 + (s.over ?? 0);
      // A piano chord takes both thumbs, so it keeps its longer rest.
      const rest = s.at !== undefined && s.chord ? 0.5 : 0.25;
      if (after < strikes.length) len = Math.min(len, times[after] - times[i] - grid.period * rest);
      len = Math.max(0, len);
    }
    return { ...s, t: times[i], len };
  });
}

/**
 * Bends the drawn beat lines to run through the notes that fall on them, as a
 * hand-made tempo map does. Parts earlier in `parts` take precedence.
 */
export function alignBeats(beats: number[], parts: Array<{ from: Strike[]; to: Strike[] }>): number[] {
  const shift: Array<number | undefined> = new Array(beats.length).fill(undefined);
  for (const { from, to } of parts) {
    let b = 0;
    for (let i = 0; i < from.length; i++) {
      while (b < beats.length && beats[b] < from[i].t - 0.002) b++;
      if (b < beats.length && Math.abs(beats[b] - from[i].t) <= 0.002 && shift[b] === undefined) {
        shift[b] = Math.max(-MAX_BEAT_SHIFT_SEC, Math.min(MAX_BEAT_SHIFT_SEC, to[i].t - from[i].t));
      }
    }
  }
  // Beats with no note on them follow their neighbours, so spacing stays even.
  const known = shift.flatMap((v, i) => (v === undefined ? [] : [i]));
  let k = 0;
  return beats.map((t, i) => {
    while (k < known.length && known[k] < i) k++;
    const next = known[k];
    const prev = known[k - 1];
    let d = shift[i];
    if (d === undefined) {
      if (next !== undefined && prev !== undefined) {
        d = shift[prev]! + ((shift[next]! - shift[prev]!) * (i - prev)) / (next - prev);
      } else d = next !== undefined ? shift[next]! : prev !== undefined ? shift[prev]! : 0;
    }
    return t + d;
  });
}
