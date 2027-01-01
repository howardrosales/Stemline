/**
 * Chart engine for drums.
 *
 * With a transcription, it says which piece was hit on which grid line
 * (`drumTranscription.ts`). Without one, kick, snare and cymbals are told apart
 * by which frequency band jumps at each attack. Either way the result is
 * simplified the way a human charts drums for two thumbs: backbone first,
 * hi-hats only where they don't crowd kick/snare, one pad per thumb, fills one
 * note at a time and fast chord streams chugged (`drumHands.ts`), repeated
 * grooves identical, and nothing faster than two thumbs can play
 * (`drumPlayability.ts`).
 */
import { Features, FPS, HOP, SILENCE_RMS, SR, fft, loudReference } from './dsp';
import { Grid, SourceEvent, Strike, clusterBars, localThreshold, maxIn, percentile } from './common';
import { barOfLine, drumBarStarts } from './drumBars';
import { chugChordStreams, highTomTest, padsFor, ridingCrashLines, singleNoteFills } from './drumHands';
import { readDrumKit } from './drumKit';
import { easeRolls, thinDrumStrikes } from './drumPlayability';
import { localPeriods, steadyTimes } from './feel';
import { applyTranscription } from './drumTranscription';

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
  /** Transcribed onset of the loudest stroke here (s). */
  onset?: number;
  /** A piece here was heard by both drum models. */
  confirmed?: boolean;
  /** General MIDI class of the lowest tom heard here. */
  tom?: number;
  /** The time-keeper heard here is the ride; `hat` = it is a hi-hat. */
  ride?: boolean;
  hat?: boolean;
}
type Hit = DrumHit;

/** A stroke further than this from its line was played between the 16ths (s). */
const OFF_GRID_SEC = 0.035;
/** Fastest tempo at which the hi-hat keeps its 8ths; above it, quarters. */
const HAT_EIGHTHS_MAX_BPM = 200;
/** Slowest-case 16th a hi-hat is still charted at (s): up to about 142 BPM. */
const HAT_SIXTEENTH_MIN_SEC = 0.105;
/** Hi-hat strokes between the 8ths that show the drummer is playing 16ths. */
const HAT_SIXTEENTHS_PER_BAR = 3;
/** The ride gets its own pad only in a song with this much hi-hat to set it apart from. */
const MIN_HAT_STROKES = 8;
/** Share of a groove's repeats that must lose a note before all of them do. */
const UNEVEN_SHARE = 0.3;

/** Ride, ride bell and second ride. */
export function isRide(cls: number): boolean {
  return cls === 51 || cls === 53 || cls === 59;
}

/**
 * Does the ride have somewhere to move away from? Judged over the whole song: a
 * part that only ever keeps time on the ride stays on the time-keeper's pad.
 */
export function rideHasOwnPad(events: readonly SourceEvent[]): boolean {
  let hats = 0;
  for (const e of events) if (e.class === 42 || e.class === 44 || e.class === 46) hats++;
  return hats >= MIN_HAT_STROKES;
}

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
  downbeats: readonly number[] = [],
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

  const starts = drumBarStarts(grid.lines, downbeats, grid.period, phase);
  // The model's own downbeats too: a grid bar line can sit a 16th beside one.
  const barTimes = starts.flatMap((i) => (i >= 0 && i < grid.lines.length ? [grid.lines[i]] : []));
  const kit = readDrumKit(events, [...barTimes, ...downbeats], grid.period);
  applyTranscription(hits, kit, starts, grid.period, (t) => {
    const c = Math.round(t * FPS);
    const rms = maxIn(f.rms, c - 2, c + 6).v;
    return rms > SILENCE_RMS && rms / loud > 0.04;
  });
  for (const h of hits) if (!h.kinds.size) h.on = false;

  const grooved = unifyGroove(hits, starts);
  const swung = swungHits(hits, starts, grid.period);

  const lanes = drumLanes(laneCount);
  const isHighTom = highTomTest(kit);
  const riding = ridingCrashLines(hits);
  const tempo = localPeriods(grid.beats, grid.period);
  const steady = steadyTimes(grid.beats, grid.lines, grid.period);
  const rideBars = rideHasOwnPad(kit) ? barsOnRide(hits, starts) : new Set<number>();
  const busyHats = barsWithSixteenthHats(hits, starts);
  type Drafted = Strike & {
    weight: number; at: number; sixteenth: boolean;
    /** Lane a chord falls back to inside a fill; set on tom hits without a crash. */
    fillLane?: number;
    /** On a beat line. */
    beat: boolean;
    /** Lane a chord keeps in a fast stream of chords. */
    chugLane?: number;
    /** A single tom note: all toms are one hand's roll, whatever their lane. */
    tom?: boolean;
    groove?: string;
    slot?: string;
  };
  const drafted: Drafted[] = [];
  for (const h of hits) {
    if (!h.on) continue;
    const bar = barOfLine(starts, h.i);
    const pos = h.i - starts[bar];
    // Hats fill the gaps at the subdivision the drummer plays: 8ths, or 16ths in
    // a bar that really has them (quarters when very fast). They never stack on
    // the backbone. In a shuffle the swung note takes the straight 8th's place.
    const offbeat = swung ? swung.has(h.i) : pos % 2 === 0;
    const beatSec = tempo[h.i >> 2];
    const fast = beatSec < 60 / HAT_EIGHTHS_MAX_BPM - 1e-3;
    const sixteenths = !swung && busyHats.has(bar) && beatSec / 4 >= HAT_SIXTEENTH_MIN_SEC - 1e-3;
    const keepsTime = pos % 4 === 0 || (!fast && offbeat) || sixteenths;
    // A crash that is being ridden keeps time the same way, on its own pad. Only
    // the bar line is still an accent worth both thumbs.
    const ridden = riding.has(h.i) && pos !== 0;
    if (ridden && (h.kinds.has('kick') || h.kinds.has('snare') || h.kinds.has('tom') || !keepsTime)) {
      h.kinds.delete('crash');
    }
    const backbone = h.kinds.has('kick') || h.kinds.has('snare') || h.kinds.has('tom') || h.kinds.has('crash');
    if (backbone || !keepsTime) h.kinds.delete('hat');
    const highTom = h.tom !== undefined && isHighTom(h.tom);
    const chosen = padsFor(h.kinds, lanes, highTom);
    if (!chosen.length) continue;
    // The ride sits away from the hats on a kit, and on the highway: its bars
    // keep time on the cymbal side, so moving to the ride can be seen.
    if (rideBars.has(bar) && h.kinds.has('hat') && !h.kinds.has('tom') && !h.kinds.has('crash')) {
      chosen[chosen.length - 1] = lanes.tom;
    }
    // A stroke well off its 16th line (swing, triplets) is timed from where it was heard.
    const late = h.onset === undefined || pos % 4 === 0 ? 0 : h.onset - h.t;
    const off = Math.abs(late) > OFF_GRID_SEC ? late : 0;
    // Speed limits are judged at the passage's steady tempo: beat-tracker jitter of
    // a few milliseconds must not decide which repeat of a groove gets thinned.
    const at = steady[h.i] + off;
    const groove = grooved.get(bar);
    const tom = h.kinds.has('tom') && !h.kinds.has('crash');
    drafted.push({
      t: at, at: h.t + off, lanes: chosen, len: 0, chord: false,
      fillLane: tom ? (highTom ? lanes.hat : lanes.tom) : undefined,
      // Counted from the bar line: the tracked grid can sit off the real beat.
      beat: pos % 4 === 0,
      // `chosen` is left pad then right pad.
      chugLane: chosen[h.kinds.has('snare') && !h.kinds.has('crash') ? 0 : chosen.length - 1],
      weight: weigh(h, pos, groove !== undefined, ridden),
      // Between the 8ths: the notes a roll gives up.
      sixteenth: pos % 2 !== 0,
      // The same groove at another tempo has its own limits, so its own cuts.
      groove: groove === undefined ? undefined : `${groove}:${beatSec}:${pos}`,
    });
  }
  const out = chugChordStreams(singleNoteFills(drafted)).map((s): Drafted => ({
    ...s,
    tom: s.fillLane !== undefined && s.lanes.length === 1 && s.lanes[0] === s.fillLane,
    slot: s.groove === undefined ? undefined : `${s.groove}:${s.lanes.join()}`,
  }));
  const eased = easeRolls(out);
  return evenRepeats(eased, thinDrumStrikes(eased)).map(({ at, lanes, len, chord }) => ({ t: at, lanes, len, chord }));
}

/**
 * A hand-made chart cuts the same notes in every repeat of a groove. Where the
 * speed limits took a note from a good share of its repeats, take it from all of
 * them. Removing notes can never break a limit.
 */
function evenRepeats<T extends { slot?: string }>(all: readonly T[], kept: readonly T[]): T[] {
  const stayed = new Set<T>(kept);
  const tally = new Map<string, { total: number; cut: number }>();
  for (const s of all) {
    if (s.slot === undefined) continue;
    const t = tally.get(s.slot) ?? { total: 0, cut: 0 };
    tally.set(s.slot, t);
    t.total++;
    if (!stayed.has(s)) t.cut++;
  }
  return kept.filter((s) => {
    const t = s.slot === undefined ? undefined : tally.get(s.slot);
    return !t || t.total < 4 || t.cut < t.total * UNEVEN_SHARE;
  });
}

/** Bars whose time-keeper is mostly the ride. Decided per bar, so it never flickers. */
function barsOnRide(hits: readonly Hit[], starts: readonly number[]): Set<number> {
  const balance = new Map<number, number>();
  for (const h of hits) {
    if (!h.on || (!h.ride && !h.hat)) continue;
    const bar = barOfLine(starts, h.i);
    balance.set(bar, (balance.get(bar) ?? 0) + (h.ride ? 1 : -1));
  }
  return new Set([...balance].flatMap(([bar, n]) => (n > 0 ? [bar] : [])));
}

/** Bars in which the hi-hat is played between the 8ths often enough to be the pattern. */
function barsWithSixteenthHats(hits: readonly Hit[], starts: readonly number[]): Set<number> {
  const count = new Map<number, number>();
  for (const h of hits) {
    if (!h.on || !h.kinds.has('hat')) continue;
    const bar = barOfLine(starts, h.i);
    if ((h.i - starts[bar]) % 2 !== 0) count.set(bar, (count.get(bar) ?? 0) + 1);
  }
  return new Set([...count].flatMap(([bar, n]) => (n >= HAT_SIXTEENTHS_PER_BAR ? [bar] : [])));
}

/** Which of two equally important 16ths stays: the same one in every bar. */
const POSITION_ORDER = [0, 8, 4, 12, 2, 10, 6, 14, 3, 11, 7, 15, 1, 9, 5, 13];

/**
 * How much a strike matters when a passage has to be thinned. In a repeated
 * groove only the pattern counts, so every repeat loses the same notes; in a
 * fill or one-off bar the harder hits are kept.
 */
function weigh(h: Hit, pos: number, repeated: boolean, ridden: boolean): number {
  const metric = pos === 0 ? 4 : pos % 4 === 0 ? 3 : pos % 2 === 0 ? 2 : 0;
  // A ridden crash is no accent: it gives way like a hi-hat.
  const piece = h.kinds.has('crash') ? (ridden ? 0 : 4) : h.kinds.has('snare') ? 1.5 : h.kinds.has('kick') ? 1 : h.kinds.has('tom') ? 0.8 : 0;
  const order = POSITION_ORDER.indexOf(pos % 16);
  // Between two equal notes, the one both models heard stays.
  const sure = h.confirmed ? 0.25 : 0;
  return metric + piece + sure + (repeated ? 0 : h.strength * 0.5) - (order < 0 ? 16 : order) * 0.001;
}

/**
 * Lines holding a swung off-beat (about two thirds through the beat), or null
 * when the song is straight. Decided for the whole song, so one late hi-hat in a
 * straight groove is not read as swing.
 */
function swungHits(hits: Hit[], starts: readonly number[], period: number): Set<number> | null {
  const swung = new Set<number>();
  let offbeats = 0;
  for (const h of hits) {
    if (!h.said.has('hat') || h.onset === undefined) continue;
    const step = (h.i - starts[barOfLine(starts, h.i)]) % 4;
    const through = step / 4 + (h.onset - h.t) / period;
    if (through < 0.38 || through > 0.88) continue;
    offbeats++;
    if (through > 0.59 && through < 0.73) swung.add(h.i);
  }
  return swung.size >= 8 && swung.size > offbeats * 0.6 ? swung : null;
}

/**
 * Cluster bars by groove and give every repeat the majority pattern.
 * Returns the groove each repeating bar belongs to.
 */
function unifyGroove(hits: Hit[], starts: readonly number[]): Map<number, number> {
  const spans = starts.slice(0, -1).map((start, n) => ({ n, start, end: starts[n + 1] }));
  const whole = spans.filter((s) => s.start >= 0 && s.end <= hits.length);
  const bars = whole.map((s) => hits.slice(s.start, s.end));
  const grooved = new Map<number, number>();
  const keys = bars.map((bar) => {
    const s = new Set<string>();
    bar.forEach((h, k) => h.on && h.kinds.forEach((kind) => s.add(`${k}:${kind}`)));
    return s;
  });
  const sim = (a: number, b: number) => {
    if (bars[a].length !== bars[b].length) return 0;
    let inter = 0;
    for (const k of keys[a]) if (keys[b].has(k)) inter++;
    return inter / (keys[a].size + keys[b].size - inter || 1);
  };
  const kinds: Kind[] = ['kick', 'snare', 'hat', 'tom', 'crash'];
  for (const group of clusterBars(bars.length, (i) => keys[i].size >= 3, sim, 0.6)) {
    if (group.length < 3) continue;
    for (const g of group) grooved.set(whole[g].n, group[0]);
    for (let k = 0; k < bars[group[0]].length; k++) {
      for (const kind of kinds) {
        // Fills and crashes are one-offs by design; leave them alone.
        if (kind === 'tom' || kind === 'crash') continue;
        const share = group.filter((g) => keys[g].has(`${k}:${kind}`)).length / group.length;
        for (const g of group) {
          const h = bars[g][k];
          // In a transcribed bar, restoring a missed hit needs an attack in the
          // audio or a near-certain pattern, and never revives a ghost note.
          // A tom the model heard is a fill, not a groove note it missed, and a
          // crash stands in for the backbeat: neither gets a drum added on top.
          // Nor does any beat the drummer spends on the toms: the groove (hi-hat
          // included) stops for a fill.
          const beat = k - (k % 4);
          const filling = bars[g].slice(beat, beat + 4).some((x) => x.said.has('tom'));
          const replaced = filling || (h.said.has('crash') && kind === 'snare');
          const restorable =
            !h.trusted || h.said.has(kind) || (!replaced && !h.ghosts.has(kind) && (h.attack || share >= 0.75));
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
  return grooved;
}
