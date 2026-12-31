/**
 * The two things a hand charter settles about the tempo map before placing a
 * note, on top of where the beats are:
 *
 *   - **Feel.** Are the off-beats straight, or swung (shuffle, 12/8)? A swung
 *     "and" sits two thirds through the beat. On a straight 16th grid it lands
 *     between two lines: it reads as an off-16th (held to the stricter rules and
 *     judged closer to the next beat than it is played) and at slow tempos it is
 *     too far from any line to be timed on its attack. So the grid's four lines
 *     per beat are bent to where the notes are. Line numbers keep their meaning
 *     (0 = beat, 2 = "and"), so every charting rule works unchanged.
 *   - **Tempo here.** Speed limits, hi-hat density and sustain lengths belong to
 *     the tempo of the passage, not to the song's usual tempo.
 */
import { median } from './common';

/** Straight time: the "and" is half way through the beat. */
export const STRAIGHT = 0.5;

/** Where a swung "and" can sit (share of the beat). */
const SWUNG: readonly [number, number] = [0.6, 0.73];
/** Where the middle note of a triplet sits. */
const MIDDLE: readonly [number, number] = [0.27, 0.4];
/** Onsets this close to a beat belong to it and say nothing about the feel. */
const ON_BEAT = 0.12;
/** Fewest swung off-beats before a feel is believed, and as a share of the beats. */
const MIN_SWUNG = 16;
const MIN_SWUNG_PER_BEAT = 0.2;
/** Share of all off-beat onsets that must be swung... */
const SWUNG_SHARE = 0.4;
/** ...and swung or triplet-middle. The rest is room for fills and stray hits. */
const TRIPLET_SHARE = 0.75;

/**
 * Where the off-beat 8th sits, from onset times measured against the beats:
 * `STRAIGHT`, or the song's swing (about 0.67 for a shuffle). Decided for the
 * whole song, and only on clear evidence: a straight song charted as swung
 * would be far worse than the reverse.
 */
export function swingOf(onsets: readonly number[], beats: readonly number[]): number {
  if (beats.length < 2) return STRAIGHT;
  const phases: number[] = [];
  let b = 0;
  for (const t of [...onsets].sort((x, y) => x - y)) {
    while (b + 2 < beats.length && beats[b + 1] <= t) b++;
    const phase = (t - beats[b]) / (beats[b + 1] - beats[b]);
    // Before the first beat or after the last there is no beat to measure in.
    if (phase >= 0 && phase < 1) phases.push(phase);
  }
  // A grid sitting a little early or late would skew every reading: the onsets
  // on the beats say by how much.
  const lag = median(phases.flatMap((p) => (p <= ON_BEAT ? [p] : p >= 1 - ON_BEAT ? [p - 1] : [])));
  const swung: number[] = [];
  let middle = 0;
  let offBeat = 0;
  for (const raw of phases) {
    const phase = (raw - lag + 1) % 1;
    if (!(phase > ON_BEAT && phase < 1 - ON_BEAT)) continue;
    offBeat++;
    if (phase >= SWUNG[0] && phase <= SWUNG[1]) swung.push(phase);
    else if (phase >= MIDDLE[0] && phase <= MIDDLE[1]) middle++;
  }
  const believed =
    swung.length >= Math.max(MIN_SWUNG, beats.length * MIN_SWUNG_PER_BEAT) &&
    swung.length >= offBeat * SWUNG_SHARE &&
    swung.length + middle >= offBeat * TRIPLET_SHARE;
  return believed ? median(swung) : STRAIGHT;
}

/**
 * Four grid lines per beat. Straight: the 16ths. Swung: the beat, the triplet
 * middle (line 1), the swung "and" (line 2) and one spare line before the next
 * beat.
 */
export function gridLines(beats: readonly number[], period: number, swing: number = STRAIGHT): number[] {
  const out: number[] = [];
  for (let b = 0; b < beats.length; b++) {
    const span = b + 1 < beats.length ? beats[b + 1] - beats[b] : period;
    if (swing === STRAIGHT) {
      for (let k = 0; k < 4; k++) out.push(beats[b] + (span * k) / 4);
    } else {
      for (const share of [0, swing / 2, swing, (1 + swing) / 2]) out.push(beats[b] + span * share);
    }
  }
  return out;
}

/** Beat gaps this close to the usual one are the usual tempo (tracker jitter, a drummer's drift). */
const SAME_TEMPO = 0.08;
/** Beats either side that decide the tempo of a passage. */
const AROUND = 6;

/**
 * Seconds per beat around each beat. It is exactly `period` wherever the tempo
 * has not really changed, so jitter of a few milliseconds never decides which
 * notes a rule keeps.
 */
export function localPeriods(beats: readonly number[], period: number): number[] {
  const gaps = beats.slice(1).map((t, i) => t - beats[i]);
  return beats.map((_, i) => {
    const near = gaps.slice(Math.max(0, i - AROUND), i + AROUND);
    const here = near.length ? median(near) : period;
    return Math.abs(here / period - 1) < SAME_TEMPO ? period : here;
  });
}

/**
 * A clock on which every passage runs at its own steady tempo: the time of each
 * grid line without the beat tracker's jitter. Speed limits are judged on it.
 */
export function steadyTimes(beats: readonly number[], lines: readonly number[], period: number): number[] {
  const periods = localPeriods(beats, period);
  let changed = 0;
  return lines.map((t, i) => {
    const b = i >> 2;
    // How far the passages before this one have run ahead or behind the usual tempo.
    if (b && i % 4 === 0) changed += periods[b - 1] - period;
    const span = b + 1 < beats.length ? beats[b + 1] - beats[b] : period;
    const share = (t - beats[b]) / span;
    return b * period + changed + share * periods[b];
  });
}
