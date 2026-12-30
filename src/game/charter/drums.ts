/**
 * Chart engine for drums.
 *
 * With a transcription, it says which piece was hit on which grid line
 * (`drumTranscription.ts`). Without one, kick, snare and cymbals are told apart
 * by which frequency band jumps at each attack. Either way the result is
 * simplified the way a human charts drums for two thumbs: backbone first,
 * hi-hats only where they don't crowd kick/snare, repeated grooves identical,
 * and nothing faster than two thumbs can play (`drumPlayability.ts`).
 */
import { Features, FPS, HOP, SILENCE_RMS, SR, fft, loudReference } from './dsp';
import { Grid, SourceEvent, Strike, clusterBars, localThreshold, maxIn, percentile, toBars } from './common';
import { thinDrumStrikes } from './drumPlayability';
import { applyTranscription } from './drumTranscription';
import type { LaneCount } from '../types';

/** Lane layout. With 4 lanes toms and crashes share the right lane. */
export function drumLanes(laneCount: number) {
  return { kick: 0, snare: 1, hat: 2, tom: 3, crash: laneCount >= 5 ? 4 : 3 };
}
export type DrumKind = 'kick' | 'snare' | 'hat' | 'tom' | 'crash';
type Kind = DrumKind;

const BANDS: Array<[number, number]> = [
  [30, 120], // kick body
  [150, 1200], // snare body
  [6000, 11000], // hats / cymbals
];

/** Amplitude per frame in each drum band. */
export function bandEnvelopes(pcm: Float32Array): Float32Array[] {
  const N = 1024;
  const frames = Math.floor(pcm.length / HOP);
  const out = BANDS.map(() => new Float32Array(frames));
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const bins = BANDS.map(([lo, hi]) => [Math.max(1, Math.round((lo * N) / SR)), Math.min(N / 2 - 1, Math.round((hi * N) / SR))]);
  for (let f = 0; f < frames; f++) {
    const start = f * HOP - N / 2;
    for (let i = 0; i < N; i++) {
      re[i] = (pcm[start + i] ?? 0) * win[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < BANDS.length; b++) {
      let e = 0;
      for (let k = bins[b][0]; k <= bins[b][1]; k++) e += re[k] * re[k] + im[k] * im[k];
      out[b][f] = Math.sqrt(e) / (N / 4);
    }
  }
  return out;
}

/** One line of the 16th grid and what is struck on it. */
export interface DrumHit {
  i: number;
  t: number;
  on: boolean;
  level: number;
  kinds: Set<Kind>;
  /** A new attack stands out in the audio here. */
  attack: boolean;
  /** Pieces the transcription reports here, ghost notes apart. */
  said: Set<Kind>;
  ghosts: Set<Kind>;
  /** 0..1, loudness of the transcribed hit against the song's usual loud hit. */
  strength: number;
  /** This bar follows the transcription. */
  trusted: boolean;
}
type Hit = DrumHit;

/**
 * General MIDI class -> drum piece. A ride keeps time, so it charts like a hat.
 * Hand percussion (tambourine, cowbell, shaker, congas) has no lane, as in
 * Guitar Hero and Rock Band drum charts.
 */
export function eventKind(cls: number): Kind | null {
  if (cls === 35 || cls === 36) return 'kick';
  if (cls >= 37 && cls <= 40) return 'snare';
  if (cls === 42 || cls === 44 || cls === 46 || cls === 51 || cls === 53 || cls === 59) return 'hat';
  if ([41, 43, 45, 47, 48, 50].includes(cls)) return 'tom';
  if (cls === 49 || cls === 52 || cls === 55 || cls === 57) return 'crash';
  return null;
}

export function chartDrums(
  pcm: Float32Array,
  f: Features,
  events: SourceEvent[],
  grid: Grid,
  phase: number,
  laneCount: number,
): Strike[] {
  const env = bandEnvelopes(pcm);
  const novelty = f.flux.map((v, i) => 0.6 * v + 0.4 * f.attack[i]);
  const floor = localThreshold(novelty);
  const reach = Math.max(1, Math.floor(Math.min(0.06, grid.period / 8) * FPS));
  const loud = loudReference(f.rms) || 1;

  const rises: number[][] = [];
  /** Attack frame -> the grid line closest to it, so one attack is one hit. */
  const claims = new Map<number, number>();
  const hits: Hit[] = grid.lines.map((t, i) => {
    const c = Math.round(t * FPS);
    const peak = maxIn(novelty, c - reach, c + reach);
    const rms = maxIn(f.rms, c - 2, c + 6).v;
    const level = rms / loud;
    const on =
      t >= 0 &&
      rms > SILENCE_RMS &&
      level > 0.06 &&
      peak.v > 0.9 &&
      peak.v - (floor[peak.i] || 0) > 0.5 &&
      maxIn(novelty, peak.i - 4, peak.i + 4).v <= peak.v;
    // How much each band jumps at this attack, compared with just before it.
    rises[i] = env.map((band) => {
      let before = Infinity;
      for (let k = peak.i - 7; k <= peak.i - 3; k++) before = Math.min(before, band[Math.max(0, k)] ?? 0);
      return Math.max(0, maxIn(band, peak.i - 2, peak.i + 3).v - (before === Infinity ? 0 : before));
    });
    // Snare body keeps ringing 25-70 ms after the hit; a kick's click does not.
    let body = 0;
    for (let k = peak.i + 2; k <= peak.i + 5; k++) body += (env[1][k] ?? 0) / 4;
    let floorBody = Infinity;
    for (let k = peak.i - 7; k <= peak.i - 3; k++) floorBody = Math.min(floorBody, env[1][Math.max(0, k)] ?? 0);
    rises[i][1] = Math.max(0, body - (floorBody === Infinity ? 0 : floorBody));
    if (on) {
      const other = claims.get(peak.i);
      if (other === undefined || Math.abs(grid.lines[other] * FPS - peak.i) > Math.abs(c - peak.i)) claims.set(peak.i, i);
    }
    return {
      i, t, on, level, kinds: new Set<Kind>(),
      attack: on, said: new Set<Kind>(), ghosts: new Set<Kind>(), strength: 0, trusted: false,
    };
  });
  const claimed = new Set(claims.values());
  for (const h of hits) if (h.on && !claimed.has(h.i)) h.on = h.attack = false;

  const ref = env.map((_, b) => percentile(hits.filter((h) => h.on).map((h) => rises[h.i][b]), 0.9));
  const strongest = Math.max(...ref, 1e-9);
  for (const h of hits) {
    if (!h.on) continue;
    const rel = (b: number) => (ref[b] > strongest * 0.04 ? rises[h.i][b] / ref[b] : 0);
    if (rel(0) > 0.4) h.kinds.add('kick');
    if (rel(1) > 0.45) h.kinds.add('snare');
    if (rel(2) > 0.2 && !h.kinds.has('snare')) h.kinds.add('hat');
    // A crash is a high-band hit that keeps washing for a while. Only guessed
    // without a transcription: a ringing tambourine or open hat washes too.
    const c = Math.round(h.t * FPS);
    const head = maxIn(env[2], c - 2, c + 6).v;
    const tail = env[2][c + Math.round(0.35 * FPS)] ?? 0;
    if (!events.length && h.i % 4 === 0 && head > ref[2] * 0.8 && tail > head * 0.3 && h.kinds.has('hat')) {
      h.kinds.delete('hat');
      h.kinds.add('crash');
    }
  }

  applyTranscription(hits, events, phase, grid.period, (t) => {
    const c = Math.round(t * FPS);
    const rms = maxIn(f.rms, c - 2, c + 6).v;
    return rms > SILENCE_RMS && rms / loud > 0.04;
  });
  for (const h of hits) if (!h.kinds.size) h.on = false;

  unifyGroove(hits, phase);

  const lanes = drumLanes(laneCount);
  const priority: Kind[] = ['crash', 'snare', 'kick', 'tom', 'hat'];
  const fast = grid.period < 0.45;
  const out: Array<Strike & { weight: number; at: number }> = [];
  for (const h of hits) {
    if (!h.on) continue;
    const backbone = h.kinds.has('kick') || h.kinds.has('snare') || h.kinds.has('tom') || h.kinds.has('crash');
    // Hats fill the gaps on 8ths (quarters when fast); they never stack on the backbone.
    if (backbone || h.i % (fast ? 4 : 2) !== 0) h.kinds.delete('hat');
    const chosen = [...new Set(priority.filter((k) => h.kinds.has(k)).slice(0, 2).map((k) => lanes[k]))].sort();
    // Speed limits are judged at the song's steady tempo: beat-tracker jitter of a
    // few milliseconds must not decide which repeat of a groove gets thinned.
    const at = (h.i * grid.period) / 4;
    if (chosen.length) out.push({ t: at, at: h.t, lanes: chosen, len: 0, chord: false, weight: weigh(h, phase) });
  }
  return thinDrumStrikes(out, laneCount as LaneCount).map(({ at, lanes, len, chord }) => ({ t: at, lanes, len, chord }));
}

/** How much a strike matters when a passage has to be thinned. */
function weigh(h: Hit, phase: number): number {
  const pos = (((h.i - phase * 4) % 16) + 16) % 16;
  const metric = pos === 0 ? 4 : pos % 4 === 0 ? 3 : pos % 2 === 0 ? 2 : 0;
  const piece = h.kinds.has('crash') ? 4 : h.kinds.has('snare') ? 1.5 : h.kinds.has('kick') ? 1 : h.kinds.has('tom') ? 0.8 : 0;
  return metric + piece + h.strength * 0.5;
}

/** Cluster bars by groove and give every repeat the majority pattern. */
function unifyGroove(hits: Hit[], phase: number): void {
  const bars = toBars(hits, phase);
  const keys = bars.map((bar) => {
    const s = new Set<string>();
    bar.forEach((h, k) => h.on && h.kinds.forEach((kind) => s.add(`${k}:${kind}`)));
    return s;
  });
  const sim = (a: number, b: number) => {
    let inter = 0;
    for (const k of keys[a]) if (keys[b].has(k)) inter++;
    return inter / (keys[a].size + keys[b].size - inter || 1);
  };
  const kinds: Kind[] = ['kick', 'snare', 'hat', 'tom', 'crash'];
  for (const group of clusterBars(bars.length, (i) => keys[i].size >= 3, sim, 0.6)) {
    if (group.length < 3) continue;
    for (let k = 0; k < 16; k++) {
      for (const kind of kinds) {
        // Fills and crashes are one-offs by design; leave them alone.
        if (kind === 'tom' || kind === 'crash') continue;
        const share = group.filter((g) => keys[g].has(`${k}:${kind}`)).length / group.length;
        for (const g of group) {
          const h = bars[g][k];
          // In a transcribed bar, restoring a missed hit needs an attack in the
          // audio or a near-certain pattern, and never revives a ghost note.
          const restorable = !h.trusted || h.said.has(kind) || (!h.ghosts.has(kind) && (h.attack || share >= 0.75));
          if (share > 0.5 && h.level > 0.06 && restorable) {
            h.kinds.add(kind);
            h.on = true;
          } else if (share < 0.3 && !(h.trusted && h.said.has(kind))) {
            // A transcribed one-off is a real variation or fill: it stays.
            h.kinds.delete(kind);
            if (!h.kinds.size) h.on = false;
          }
        }
      }
    }
  }
}
