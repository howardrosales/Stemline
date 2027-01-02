/**
 * Chart engine for pitched instruments (guitar, bass, piano).
 *
 * One pipeline, one profile per instrument:
 *   1. find real attacks in the stem on a shared 16th-note grid,
 *   2. decide single note vs chord from the transcription,
 *   3. make repeated bars chart identically,
 *   4. give notes readable lane shapes that follow the melody contour,
 *   5. add sustains only where the stem really keeps ringing.
 *
 * Guitar finds its notes in the audio ("charter v2"), then adds the hand-charting
 * rules in `guitar.ts`: the transcription decides chord or single note, recovers
 * hammer-ons and confirms let-ring sustains, and two-thumb speed limits apply.
 *
 * Bass and piano set `eventAssist`, which also lets the transcription
 * act as a second witness: it confirms quiet notes, new pitches under a ringing
 * one and written sustains, and repeated bars may not gain an unheard note.
 *
 * The bass profile is also `mono`, and adds the rules in `bass.ts`, the lanes in
 * `bassPositions.ts` and the sustains in `bassSustains.ts`. The piano
 * profile is `keys`, and adds the rules in `piano.ts`: its transcription decides
 * which notes exist, and its key releases decide the sustains. Its lanes are
 * planned in `pianoLanes.ts`.
 */
import { Band, Features, FPS, SR, SILENCE_RMS, fft } from './dsp';
import {
  BASS_CHART_LIMITS, GUITAR_LIMITS, TRILL_THUMB_COST, applyBassDynamics, bassDynamics, bassLanes, limitSpeed,
} from './bass';
import type { SpeedLimits } from './bass';
import { dropBassOvertones } from './bass';
import { bassPositions } from './bassPositions';
import { bassSustains } from './bassSustains';
import { dropBassThumps, fillBassPitches } from './bassWitness';
import {
  QUIET_GATE, Voicing, chordShapeMap, decideVoicedChords, guitarSustains, isLegato, isStruck, strokeAt, voicingOf,
  witnessedStroke, WEAK_ATTACK,
} from './guitar';
import { attackShare, isOneAttack, isWaver } from './guitarAttacks';
import { SAME_SOUND, soundComparer } from './repeatSound';
import { anchorPassingNotes, chordRoot, copiesAlike, dropLoneCopies, dropStraySixteenths, restrikesAlike } from './guitarHabits';
import type { AttackShare } from './guitarAttacks';
import { Grid, PatternBars, SourceEvent, Strike, clusterBars, localThreshold, maxIn, toBars } from './common';
import { localPeriods } from './feel';
import { hasSecondOpinion, opinionAt } from './handRules';
import {
  KEY_RING_FLOOR, PIANO_LIMITS, decidePianoChords, pianoHarmony, pianoLanes, pianoStrikes, pianoSustains,
} from './piano';

export type PitchedStem = 'guitar' | 'bass' | 'piano';

export interface Profile {
  band: Band;
  threshold: number;
  minAttack: number;
  /** Weight of the attack band vs broadband flux (0..1). */
  attackMix: number;
  sixteenthPenalty: number;
  sixteenthFloor: number;
  ringStrength: number;
  gate: number;
  consensus: number;
  chords: 'power' | 'poly' | 'none';
  /** Which voice of a cluster drives the lane: the bass note or the melody on top. */
  voice: 'low' | 'high';
  /** Let the transcription back up the audio (legato, slow or quiet parts). */
  eventAssist: boolean;
  /** Hand-charted piano rules (`piano.ts`). */
  keys?: boolean;
  /** Place a dominant pitch mid-highway rather than at the low edge. */
  centredLanes?: boolean;
  /**
   * One note at a time (bass): a bar keeps its own transcribed notes and
   * pitches, soft 16ths count when transcribed, every played note is charted,
   * and lanes are laid out as hand positions.
   */
  mono?: boolean;
  /** Hand-charted guitar rules (`guitar.ts`). */
  fretted?: boolean;
  /** Two-thumb speed limits. Bass applies its own through `mono`. */
  limits?: SpeedLimits;
  /** Smallest distance between notes, in 16ths. */
  minSlotGap: number;
  /** Hold rules: minimum ring, minimum gap to the next note (beats), ring floor (of attack level). */
  holdMinBeats: number;
  holdGapBeats: number;
  ringFloor: number;
}

export const PROFILES: Record<PitchedStem, Profile> = {
  // Pick strokes, power chords. Values tuned against a real separated stem.
  guitar: {
    band: { lo: 70, hi: 8000, pick: 2000 },
    threshold: 0.1, minAttack: 1.3, attackMix: 0.6, sixteenthPenalty: 0.6, sixteenthFloor: 0.4,
    ringStrength: 2.2, gate: 0.4, consensus: 0.35,
    chords: 'power', voice: 'low', eventAssist: false, minSlotGap: 1,
    holdMinBeats: 0.65, holdGapBeats: 0.7, ringFloor: 0.3, fretted: true, limits: GUITAR_LIMITS,
  },
  // Monophonic driving line: low-band onsets, legato slides confirmed by pitch events.
  bass: {
    band: { lo: 30, hi: 2500, pick: 600 },
    threshold: 0.1, minAttack: 1.2, attackMix: 0.35, sixteenthPenalty: 0.8, sixteenthFloor: 0.6,
    ringStrength: 2.2, gate: 0.35, consensus: 0.35,
    chords: 'none', voice: 'low', eventAssist: true, minSlotGap: 1,
    holdMinBeats: 1, holdGapBeats: 1.4, ringFloor: 0.4, centredLanes: true, mono: true,
  },
  // Hammered and decaying: melody on top, real chords as two-lane bars.
  piano: {
    band: { lo: 55, hi: 8000, pick: 1800 },
    threshold: 0.1, minAttack: 1.2, attackMix: 0.4, sixteenthPenalty: 0.6, sixteenthFloor: 0.4,
    ringStrength: 2.2, gate: 0.25, consensus: 0.4,
    chords: 'poly', voice: 'high', eventAssist: true, minSlotGap: 1,
    holdMinBeats: 0.9, holdGapBeats: 1.5, ringFloor: 0.2, centredLanes: true, keys: true, limits: PIANO_LIMITS,
  },
};

export interface Slot {
  i: number;
  t: number;
  strength: number;
  level: number;
  on: boolean;
  chord: boolean;
  /** Piano: the chord is only two different notes. */
  dyad?: boolean;
  /** Piano: how many different notes this bar struck here. */
  keys?: number;
  /** Piano: the keys struck here are too far apart for one hand. */
  hands?: boolean;
  /** Piano: both hands full (`isFullHit`). */
  full?: boolean;
  /** Piano: when its first key was struck (s). */
  struck?: number;
  /** Piano: how long the melody key stays down (s). */
  keySec?: number;
  /** Piano: how long the chord stays down, melody and bottom key together (s). */
  chordSec?: number;
  /** Piano: the lowest key struck here, and how long it stays down (s). */
  low?: number;
  lowSec?: number;
  /** midi pitch, -1 unknown */
  root: number;
  /** This very bar has some sign of a note here (transcribed, or a clear peak). */
  heard: boolean;
  /** The transcription has a note starting here. */
  backed?: boolean;
  /** Played clearly harder than the notes around it (bass, guitar, piano). */
  accent?: boolean;
  /** Guitar: chord or single note, as transcribed. */
  voicing?: Voicing;
  /** Guitar: a hammer-on or pull-off, which has no attack to speak of. */
  legato?: boolean;
  /** Guitar: the transcription has a note starting here. */
  written?: boolean;
  /** Guitar and bass: a written note in a passage far quieter than the rest of the song. */
  hushed?: boolean;
  /** Guitar: pitch classes of the transcribed stroke. */
  classes?: number[];
  /** Guitar: a written stroke sits on this line: it is not ringing. */
  restruck?: boolean;
  /** Guitar: neither model wrote this note; its pitch is read from the audio. */
  byEar?: boolean;
  /** Both transcription models heard the note here. */
  confirmed?: boolean;
  /** In an intro, verse, bridge or outro, clear of its fill (`handRules.ts`). */
  calm?: boolean;
}

/** What is sounding at time t according to the transcription. */
function harmony(events: SourceEvent[], t: number, profile: Profile): { root: number; chord: boolean; dyad?: boolean } {
  if (profile.keys) return pianoHarmony(events, t);
  let near = events.filter((e) => Math.abs(e.onset - t) <= 0.07);
  if (!near.length) near = events.filter((e) => e.onset <= t + 0.02 && (e.offset ?? e.onset) >= t + 0.04);
  if (!near.length) return { root: -1, chord: false };
  // A single-line part: the note that starts closest, not the lowest one nearby.
  if (profile.mono) {
    const closest = near.reduce((a, b) => (Math.abs(b.onset - t) < Math.abs(a.onset - t) ? b : a));
    return { root: closest.pitch ?? -1, chord: false };
  }
  // Guitar reads one stroke, so the next 16th never changes this note's pitch.
  if (profile.fretted) {
    const stroke = strokeAt(events, t);
    if (stroke.length) near = stroke;
  }
  const pitches = [...new Set(near.map((e) => e.pitch ?? -1))].filter((p) => p >= 0).sort((a, b) => a - b);
  if (!pitches.length) return { root: -1, chord: false };
  const low = pitches[0];
  const high = pitches[pitches.length - 1];
  const chord = profile.chords === 'power' && high - low >= 3;
  return { root: profile.voice === 'low' ? low : high, chord };
}

/** Autocorrelation pitch estimate, used when the transcription has nothing for a note. */
export function estimatePitch(pcm: Float32Array, t: number): number {
  const N = 4096;
  const start = Math.round((t + 0.02) * SR);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  let energy = 0;
  for (let i = 0; i < N / 2; i++) {
    re[i] = pcm[start + i] ?? 0;
    energy += re[i] * re[i];
  }
  if (Math.sqrt(energy / (N / 2)) < SILENCE_RMS) return -1;
  fft(re, im);
  for (let i = 0; i < N; i++) {
    re[i] = re[i] * re[i] + im[i] * im[i];
    im[i] = 0;
  }
  fft(re, im);
  const min = Math.floor(SR / 1000);
  const max = Math.ceil(SR / 40);
  let best = 0;
  for (let l = min; l <= max; l++) if (re[l] > re[l - 1] && re[l] >= re[l + 1]) best = Math.max(best, re[l]);
  if (best < re[0] * 0.3) return -1;
  // Shortest lag close to the strongest peak avoids octave-down errors.
  for (let l = min; l <= max; l++) {
    if (re[l] > re[l - 1] && re[l] >= re[l + 1] && re[l] >= best * 0.85) {
      return Math.round(69 + 12 * Math.log2(SR / l / 440));
    }
  }
  return -1;
}

/** A transcribed onset this close to a grid line is a note written there (s). */
const WRITTEN_SEC = 0.05;

/** Is there a real attack in the stem at `t`? */
export function attackAt(f: Features, t: number, profile: Profile): boolean {
  const c = Math.round(t * FPS);
  let peak = 0;
  for (let i = Math.max(0, c - 4); i <= Math.min(f.flux.length - 1, c + 4); i++) {
    peak = Math.max(peak, (1 - profile.attackMix) * f.flux[i] + profile.attackMix * f.attack[i]);
  }
  return peak > profile.minAttack;
}

/** Step 1: one slot per 16th, switched on where the stem has a real attack. */
export function detectSlots(
  f: Features,
  events: SourceEvent[],
  grid: Grid,
  profile: Profile,
  /** Bass and guitar: notes only the second transcriber heard. Never charted by themselves. */
  witness: readonly SourceEvent[] = [],
): Slot[] {
  const novelty = f.flux.map((v, i) => (1 - profile.attackMix) * v + profile.attackMix * f.attack[i]);
  const floor = localThreshold(novelty);
  const sorted = [...events].sort((a, b) => a.onset - b.onset);
  const second = profile.fretted ? [...witness].sort((a, b) => a.onset - b.onset) : [];
  const reach = Math.max(1, Math.floor(Math.min(0.06, grid.period / 8) * FPS));

  const slots: Slot[] = grid.lines.map((t, i) => {
    const c = Math.round(t * FPS);
    const peak = maxIn(novelty, c - reach, c + reach);
    const isPeak = peak.v > 0 && maxIn(novelty, peak.i - 4, peak.i + 4).v <= peak.v;
    const rms = maxIn(f.rms, c, c + 8).v;
    const level = rms / f.loud;
    const backed = profile.eventAssist && sorted.some((e) => Math.abs(e.onset - t) <= 0.05);
    // A transcribed note in a quiet passage is playing, not bleed.
    let audible = t >= 0 && level > profile.gate * (backed ? 0.5 : 1) && rms > SILENCE_RMS;
    // Guitar and bass: a written note in a quiet verse is playing, however loud the chorus.
    const hushed =
      !audible && Boolean(profile.fretted || profile.mono) && t >= 0 && level > QUIET_GATE && rms > SILENCE_RMS &&
      sorted.some((e) => Math.abs(e.onset - t) <= WRITTEN_SEC);
    if (hushed) audible = true;
    const need = profile.threshold + (i % 2 ? profile.sixteenthPenalty : 0);
    const strength = peak.v - (floor[peak.i] || 0);
    let on = audible && isPeak && peak.v > profile.minAttack + (i % 2 ? profile.sixteenthFloor : 0) && strength > need;
    // Soft attacks on beats and 8ths.
    if (!on && (backed || hushed) && audible && i % 2 === 0) on = peak.v > profile.minAttack * 0.45;
    // Hammer-ons and slides barely make a peak. A transcribed note counts there
    // when it moves to a new pitch, or (on a 16th) shows at least a small one.
    if (!on && profile.mono && audible) {
      const half = Math.min(0.05, grid.period / 8);
      const k = sorted.findIndex((e) => Math.abs(e.onset - t) <= half);
      if (k >= 0) {
        const prev = sorted[k - 1];
        const step = prev ? (sorted[k].pitch ?? 0) - (prev.pitch ?? 0) : 0;
        // An octave or twelfth appearing over a note still sounding is an overtone.
        const overtone = [12, 19, 24].includes(step) && (prev.offset ?? prev.onset) > t + 0.05;
        const moved = step !== 0 && !overtone;
        on = moved || (i % 2 === 1 && peak.v > profile.minAttack * 0.45);
      }
    }
    // A hammer-on or pull-off, on a beat or 8th of an audible stem.
    let legato = false;
    if (!on && profile.fretted && audible && i % 2 === 0) {
      on = legato = isLegato(sorted, t, Math.min(0.05, grid.period / 8));
    }
    const h = on ? harmony(sorted, t, profile) : { root: -1, chord: false };
    const heard = backed || (isPeak && peak.v > profile.minAttack * 0.8);
    const slot: Slot = { i, t, strength, level, on, chord: h.chord, dyad: h.dyad, root: h.root, heard, backed };
    if (profile.mono) slot.hushed = hushed;
    if (profile.fretted) {
      slot.legato = legato;
      slot.written = sorted.some((e) => Math.abs(e.onset - t) <= WRITTEN_SEC);
      slot.hushed = hushed;
      if (on) voiceSlot(slot, sorted, second, profile);
    }
    return slot;
  });

  if (hasSecondOpinion(sorted)) applySecondOpinion(slots, sorted, novelty, profile);
  if (profile.fretted) {
    restoreStruck(slots, sorted, second, novelty, grid, profile);
    muteGestures(slots, sorted, second);
    const share = attackShare(f, profile.attackMix, sorted);
    muteWavers(slots, sorted, second, share);
    joinOneAttack(slots, sorted, grid, share);
  }
  if (profile.mono) {
    applyBassDynamics(slots, sorted);
    // With no transcription at all there is nothing to check a thump against.
    if (sorted.length) dropBassThumps(slots, [...sorted, ...witness].map((e) => e.onset).sort((a, b) => a - b), f);
  }
  if (profile.fretted) markAccents(slots, sorted);
  // Piano: the struck keys are the notes, so none of them is a "ringing" misread.
  if (profile.keys && sorted.length) pianoStrikes(slots, sorted, grid.period, profile.gate);
  else muteRinging(slots, novelty, f, profile);
  return slots;
}

/** Guitar chord or single note, pitch and pitch classes for a slot switched on. */
function voiceSlot(s: Slot, sorted: SourceEvent[], second: readonly SourceEvent[], profile: Profile): void {
  Object.assign(s, harmony(sorted, s.t, profile));
  const pitches = strokeAt(sorted, s.t).flatMap((e) => (e.pitch === undefined ? [] : [e.pitch]));
  s.voicing = voicingOf(pitches);
  s.classes = pitches.map((p) => p % 12);
  // The first transcriber wrote no stroke here (at most a note still ringing):
  // the second model may have heard what was struck.
  const other = pitches.length ? undefined : witnessedStroke(second, s.t);
  if (other) Object.assign(s, other, { chord: other.voicing === 'chord' });
  // A chord is named by its harmony, not by whichever string was written lowest.
  if (s.voicing === 'chord' && pitches.length) s.root = chordRoot(pitches, s.root);
}

/**
 * Guitar: a written stroke is not lost because its attack is weak (`isStruck`).
 * Each stroke goes to its nearest grid line only, and not beside a note already
 * found for it. Ghost notes stay out.
 */
function restoreStruck(
  slots: Slot[],
  sorted: SourceEvent[],
  second: readonly SourceEvent[],
  novelty: Float32Array,
  grid: Grid,
  profile: Profile,
): void {
  const marks = bassDynamics(sorted);
  let line = 0;
  let done = -1;
  for (const e of sorted) {
    while (line + 1 < slots.length && Math.abs(slots[line + 1].t - e.onset) <= Math.abs(slots[line].t - e.onset)) line++;
    const s = slots[line];
    if (!s || line === done || marks.get(e) === 'ghost') continue;
    const reach = Math.min(WRITTEN_SEC, grid.period / 8);
    if (Math.abs(s.t - e.onset) > reach || s.t < 0 || s.level <= QUIET_GATE) continue;
    if (s.on) {
      s.restruck = true;
      continue;
    }
    if ([slots[line - 1], slots[line + 1]].some((n) => n?.on && Math.abs(n.t - e.onset) <= 0.07)) continue;
    const c = Math.round(s.t * FPS);
    const evidence = maxIn(novelty, c - 4, c + 4).v >= profile.minAttack * WEAK_ATTACK;
    // Only one of two models, on an off-16th: the audio has to show something.
    if (!evidence && s.i % 2 === 1 && hasSecondOpinion(sorted) && opinionAt(sorted, s.t) === 'doubtful') continue;
    if (!isStruck(sorted, e.onset, reach, evidence)) continue;
    done = line;
    s.on = s.restruck = s.heard = s.written = true;
    voiceSlot(s, sorted, second, profile);
  }
}

/**
 * Marks the notes both models heard, and drops doubtful off-16ths (bass and
 * guitar). Piano keeps every struck key: Transkun is the specialist there, and a
 * soft pedalled note is exactly what the second model misses.
 */
function applySecondOpinion(slots: Slot[], sorted: SourceEvent[], novelty: Float32Array, profile: Profile): void {
  for (const s of slots) {
    if (!s.on) continue;
    const opinion = opinionAt(sorted, s.t);
    s.confirmed = opinion === 'confirmed';
    if (opinion !== 'doubtful' || profile.keys || s.i % 2 === 0) continue;
    const c = Math.round(s.t * FPS);
    // A clear pick or pluck is evidence enough on its own.
    if (maxIn(novelty, c - 4, c + 4).v >= profile.ringStrength) continue;
    // Still "heard": a riff that repeats can vote it back.
    s.on = s.backed = false;
    s.written = false;
  }
}

/** Accents outlast their neighbours when a fast guitar line is thinned. */
function markAccents(slots: Slot[], sorted: SourceEvent[]): void {
  const loud = [...bassDynamics(sorted)].flatMap(([e, mark]) => (mark === 'accent' ? [e.onset] : []));
  if (!loud.length) return;
  for (const s of slots) if (s.on) s.accent = loud.some((t) => Math.abs(t - s.t) <= 0.05);
}

/**
 * Guitar: a string being bent or shaken pulses in level and tone, which reads as
 * attacks. Inside such a gesture (`guitarBends.ts`) only a written note counts.
 */
function muteGestures(slots: Slot[], sorted: readonly SourceEvent[], second: readonly SourceEvent[]): void {
  const gestures = [...sorted, ...second].filter((e) => e.gesture);
  if (!gestures.length) return;
  const written = (t: number) => [sorted, second].some((list) => list.some((e) => Math.abs(e.onset - t) <= 0.07));
  for (const s of slots) {
    if (!s.on && !s.heard) continue;
    const inside = gestures.some((e) => s.t > e.onset + 0.07 && s.t < (e.offset ?? e.onset) - 0.05);
    // Not "heard" either, so a repeated bar cannot vote it back.
    if (inside && !written(s.t)) s.on = s.heard = false;
  }
}

/** Guitar: a ringing note that wavers is not played again (`guitarAttacks.ts`). */
function muteWavers(slots: Slot[], sorted: readonly SourceEvent[], second: readonly SourceEvent[], share: AttackShare): void {
  if (!sorted.length) return;
  const written = second.length ? [...sorted, ...second] : sorted;
  // Not "heard" either, so a repeated bar cannot vote it back.
  for (const s of slots) if (s.on && !s.legato && isWaver(written, s.t, share)) s.on = s.heard = false;
}

/**
 * Guitar: two neighbouring lines with one attack between them are one note. The
 * one with the clearer attack stays. A hammer-on or pull-off keeps both.
 */
function joinOneAttack(slots: Slot[], sorted: readonly SourceEvent[], grid: Grid, share: AttackShare): void {
  if (!sorted.length) return;
  let a: Slot | undefined;
  for (const b of slots) {
    if (!b.on) continue;
    if (!a || b.legato || !isOneAttack(a.t, b.t, share, Boolean(a.written) !== Boolean(b.written)) || isLegato(sorted, b.t, Math.min(WRITTEN_SEC, grid.period / 8))) {
      a = b;
      continue;
    }
    // On a tie the beat, then the earlier line, is where a charter puts it.
    const gain = share.peak(b.t).share - share.peak(a.t).share;
    const later = gain > 0.15 || (gain > -0.15 && b.i % 2 === 0 && a.i % 2 === 1);
    const [keep, drop] = later ? [b, a] : [a, b];
    // The note the transcription wrote says what was played.
    if (drop.written && !keep.written) {
      const { root, voicing, classes, chord } = drop;
      Object.assign(keep, { root, voicing, classes, chord, written: true });
    }
    drop.on = drop.heard = false;
    a = keep;
  }
}

/** A note heard as single needs this share of a usual attack to be charted as a chord. */
const STRUM_ATTACK = 0.75;

/**
 * Guitar: the other strokes on a root may say "chord", for a string the
 * transcriber dropped. A soft pick is not a strum: it stays the one note heard.
 */
function strumsOnly(hits: Slot[], share: AttackShare): void {
  for (const h of hits) if (h.chord && h.voicing !== 'chord' && share.peak(h.t).share < STRUM_ATTACK) h.chord = false;
}

/** Long stretches of weak peaks with no level drop are one ringing note, not strumming. */
function muteRinging(slots: Slot[], novelty: Float32Array, f: Features, profile: Profile): void {
  const hard = (s: Slot) => {
    const c = Math.round(s.t * FPS);
    return maxIn(novelty, c - 4, c + 4).v >= profile.ringStrength;
  };
  const on = slots.filter((s) => s.on);
  let a = 0;
  for (let b = 1; b <= on.length; b++) {
    if (b < on.length && !hard(on[b])) continue;
    const start = Math.round(on[a].t * FPS) + 8;
    const end = b < on.length ? Math.round(on[b].t * FPS) - 6 : Math.round(on[b - 1].t * FPS);
    if (b - a > 3 && on[b - 1].i - on[a].i >= 8) {
      const level = maxIn(f.rms, start - 8, start + 8).v;
      let low = Infinity;
      for (let i = start; i < Math.min(end, start + Math.round(2 * FPS)); i++) low = Math.min(low, f.rms[i]);
      if (low > level * 0.55) {
        // A melody moving over a sustained level is played, not ringing: a
        // picked arpeggio never lets the level drop either.
        let pitch = on[a].root;
        for (let k = a + 1; k < b; k++) {
          // For guitar an octave is not a move: it is as likely an overtone.
          const moved = profile.eventAssist
            ? on[k].root !== pitch
            : Boolean(on[k].written) && on[k].root % 12 !== pitch % 12;
          if (on[k].root >= 0 && moved) pitch = on[k].root;
          // Nor a hushed one: its soft strokes never look hard, and it already
          // has two witnesses (a written note and an audio peak).
          else if (!on[k].legato && !on[k].hushed && !on[k].restruck) on[k].on = false;
        }
      }
    }
    a = b;
  }
}

/**
 * Is this pitch the usual one, misread? An octave slip always is. A guitar
 * chord that still contains the usual root merely lost its lowest string.
 */
function isSlip(m: Slot, usual: number): boolean {
  if (m.root % 12 === usual % 12) return true;
  // A twelfth above: the overtone was heard and the string under it was not.
  if (m.written && m.root - usual === 19) return true;
  return Boolean(m.voicing === 'chord' && m.classes?.includes(usual % 12));
}

/** Repeated bars must look identical on the highway: apply each cluster's majority. */
function unifyRepeats(
  slots: Slot[],
  phase: number,
  profile: Profile,
  given?: PatternBars,
  alike?: Alike,
): Slot[][] {
  const { consensus } = profile;
  /** Per place in a repeated bar, that line in every copy. */
  const places: Slot[][] = [];
  const bars = toBars(slots, phase, given);
  const length = given?.length ?? 16;
  const vec = bars.map((bar) => bar.map((s) => (s.on ? 1 : 0)));
  const sim = (a: number, b: number): number => {
    let inter = 0;
    let uni = 0;
    let same = 0;
    let both = 0;
    for (let k = 0; k < length; k++) {
      if (vec[a][k] || vec[b][k]) uni++;
      if (vec[a][k] && vec[b][k]) {
        inter++;
        const x = bars[a][k].root;
        const y = bars[b][k].root;
        if (x >= 0 && y >= 0) {
          both++;
          if (x % 12 === y % 12) same++;
        }
      }
    }
    if (!uni) return 0;
    return (inter / uni) * (both ? 0.4 + 0.6 * (same / both) : 0.8);
  };

  const groups = clusterBars(bars.length, (i) => vec[i].filter(Boolean).length >= 3, sim);
  for (const group of groups) {
    if (group.length < 2) continue;
    for (let k = 0; k < length; k++) {
      const members = group.map((g) => bars[g][k]);
      const onCount = members.filter((m) => m.on).length;
      const keep = onCount / members.length > consensus || (onCount * 2 === members.length && k % 2 === 0);
      const chordVotes = members.filter((m) => m.on && m.chord).length;
      const dyadVotes = members.filter((m) => m.on && m.chord && m.dyad).length;
      const roots = new Map<number, number>();
      for (const m of members) if (m.on && m.root >= 0) roots.set(m.root, (roots.get(m.root) ?? 0) + 1);
      const top = [...roots.entries()].sort((a, b) => b[1] - a[1])[0];
      // Guitar: a repeated stroke is voiced the way most of its copies were heard.
      const heardAs = members.flatMap((m) => (m.on && m.voicing ? [m.voicing] : []));
      const chordsHeard = heardAs.filter((v) => v === 'chord').length;
      const voicing: Voicing | undefined = heardAs.length
        ? chordsHeard * 2 >= heardAs.length ? 'chord' : 'single'
        : undefined;
      for (const m of members) {
        const struck = { chord: m.chord, dyad: Boolean(m.dyad) };
        // Never invent notes where this particular bar is silent.
        // Transcription-assisted parts keep their own quiet notes, and gain one
        // only where this bar shows a sign of it.
        const audible = profile.eventAssist
          ? m.on || (m.level > 0.25 && m.heard)
          // Guitar: a written note this bar already has is not lost for being quiet.
          // One it lacks needs a sign here (written, or a peak): level alone is
          // also what a held note sounds like, and that hold must not be cut.
          : profile.fretted
            ? m.on ? m.level > 0.25 || Boolean(m.written) : m.level > 0.25 && Boolean(m.written || m.heard)
            : m.level > 0.25;
        // A fill or pickup this bar really plays is never voted away.
        const ownNote = Boolean(((profile.mono || profile.keys) && m.backed) || (profile.fretted && m.written));
        m.on = keep ? audible : m.on && ownNote;
        if (m.on) {
          if (voicing) m.voicing = voicing;
          // Keys need a clear majority: a tie must not turn single notes into chords.
          m.chord = profile.chords === 'poly' ? chordVotes * 2 > onCount : chordVotes * 2 >= onCount;
          m.dyad = dyadVotes * 2 > chordVotes;
          if (profile.keys && m.backed) {
            // Keys: what this bar struck stands. Repeats may only repair a
            // dropped key, never turn one note into a chord or a chord into one.
            const repaired = !struck.chord && chordVotes * 2 > onCount && (m.keys ?? 0) >= 2;
            const full = dyadVotes * 2 <= chordVotes && chordVotes * 2 > onCount;
            m.chord = struck.chord || repaired;
            m.dyad = repaired ? m.dyad : struck.dyad && !full;
          }
          // A transcribed bass, guitar or lead note keeps its own pitch (that is the
          // chord change or turnaround); only a transcriber slip is corrected.
          const own = ownNote && m.root >= 0;
          // Bass: a pitch both models heard in this very bar is no slip. It is
          // the octave pop or turnaround the player is listening for.
          const sure = profile.mono && own && m.confirmed;
          // Piano: a struck key is what it is. An octave up in a repeat is played
          // higher, not a slip.
          const struckKey = profile.keys && own;
          if (top && top[1] * 2 >= onCount && !sure && !struckKey && (!own || isSlip(m, top[0]))) m.root = top[0];
        }
      }
      if (alike) sameSoundSameNote(members, alike);
      places.push(members);
    }
  }
  return places;
}

/** How alike two copies of one place in a riff sound (0..1). */
type Alike = (a: Slot, b: Slot) => number;

/** Most copies one note is compared with: enough to outvote a few slips. */
const COPIES = 12;

/**
 * Guitar: a copy of a riff written differently from the copies that sound the
 * same was misread. It takes their pitch, so they all get the same lanes and the
 * same chord or single. A copy that sounds different is a fill or variation and
 * keeps its own. Only copies that sound alike vote, so two versions of a riff
 * (first and second ending) are each read on their own.
 */
function sameSoundSameNote(members: Slot[], alike: Alike): void {
  const on = members.filter((m) => m.on && m.root >= 0);
  if (on.length < 3) return;
  // Decided from what was written, so one correction never feeds the next.
  const changes = on.map((m) => {
    const stride = Math.max(1, Math.floor(on.length / COPIES));
    const peers = on.filter((p, k) => p !== m && k % stride === 0 && alike(m, p) >= SAME_SOUND);
    const votes = new Map<number, Slot[]>();
    for (const p of [m, ...peers]) votes.set(p.root, [...(votes.get(p.root) ?? []), p]);
    const [root, agreeing] = [...votes].sort((a, b) => b[1].length - a[1].length)[0];
    // A clear majority only: two readings of two copies settle nothing.
    const clear = agreeing.length >= 2 && agreeing.length * 2 > peers.length + 1;
    if (!clear || root === m.root) return undefined;
    const { voicing, classes, chord } = agreeing[0];
    return { root, voicing, classes, chord };
  });
  on.forEach((m, k) => Object.assign(m, changes[k]));
}

/**
 * Without a transcription to say otherwise: low spaced stabs are power chords;
 * quick runs are single notes.
 */
function lowStabs(hits: Slot[]): (h: Slot, k: number) => boolean {
  const roots = hits.filter((h) => h.root >= 0).map((h) => h.root).sort((a, b) => a - b);
  const low = roots[Math.floor(roots.length * 0.75)] ?? -1;
  return (h, k) => {
    const before = k ? h.i - hits[k - 1].i : 16;
    return before > 1 && h.root >= 0 && (h.root <= low || (h.chord && h.root <= low + 4));
  };
}

/** The lane a pitch belongs on, by where it sits in the part's whole range. */
function homeLane(hits: Slot[], laneCount: number, centred: boolean): (p: number) => number {
  const sorted = hits.filter((s) => !s.chord && s.root >= 0).map((s) => s.root).sort((a, b) => a - b);
  const top = laneCount - 1;
  return (p: number): number => {
    if (!sorted.length) return 1;
    let r = 0;
    while (r < sorted.length && sorted[r] < p) r++;
    // A pitch that fills much of the part sits in the middle of its own share,
    // so a one-note line is not pinned to the left edge.
    if (centred) {
      let end = r;
      while (end < sorted.length && sorted[end] === p) end++;
      r = (r + end) / 2;
    }
    return Math.min(top, Math.floor((r / sorted.length) * laneCount));
  };
}

/** Single-note lines follow the melodic contour: same pitch = same lane, up = right. */
function assignLanes(hits: Slot[], laneCount: number, centred = false): number[][] {
  const shapes = chordShapeMap(hits.filter((h) => h.chord), laneCount);
  const top = laneCount - 1;
  const home = homeLane(hits, laneCount, centred);

  const out: number[][] = [];
  let lane = 1;
  let pitch = -1;
  let prevSlot = -99;
  let lastShape: readonly number[] = [0, 2];
  for (const s of hits) {
    if (s.chord) {
      const shape = s.root >= 0 ? (shapes.get(s.root % 12) ?? lastShape) : lastShape;
      lastShape = shape;
      out.push([...shape]);
      lane = shape[0];
      pitch = s.root;
    } else {
      const rest = s.i - prevSlot > 6;
      const p = s.root >= 0 ? s.root : pitch;
      if (rest || pitch < 0) {
        lane = p >= 0 ? home(p) : lane;
      } else if (p !== pitch) {
        const diff = p - pitch;
        const step = Math.abs(diff) >= 7 ? 2 : 1;
        let next = lane + Math.sign(diff) * step;
        // Hit an edge: re-centre instead of repeating a lane for a new pitch.
        if (next > top) next = lane === top ? top - 2 : top;
        if (next < 0) next = lane === 0 ? 2 : 0;
        lane = next;
      }
      pitch = p;
      out.push([lane]);
    }
    prevSlot = s.i;
  }
  return out;
}

/** Guitar lanes: chords keep their fixed shapes, single notes sit in hand positions. */
function frettedLanes(
  hits: Slot[],
  laneCount: number,
  phase: number,
  limits: SpeedLimits,
  patterns?: PatternBars,
): number[][] {
  const shapes = chordShapeMap(hits.filter((h) => h.chord), laneCount);
  const singles = hits.filter((h) => !h.chord);
  // A chugged chord root belongs under its chord, on the shape's lower lane.
  const roots = new Map(hits.filter((h) => h.chord && h.root >= 0).map((h) => [h.root, shapes.get(h.root % 12)!]));
  const range = homeLane(singles, laneCount, true);
  const home = (pitch: number) => roots.get(pitch)?.[0] ?? range(pitch);
  // Fast pairs of different notes straddle the two thumbs, as on bass, and a
  // trill insists: rocking one thumb is the hardest thing to play on a phone.
  const placed = bassLanes(singles, laneCount, phase, home, patterns, limits, true, TRILL_THUMB_COST, true);
  const fallback: readonly [number, number] = [0, 2];
  let k = 0;
  const lanes = hits.map((h) => {
    if (!h.chord) return placed[k++];
    const shape = shapes.get(h.root % 12) ?? fallback;
    return [...shape];
  });
  anchorPassingNotes(hits, lanes, shapes);
  breakLaneRuns(hits, lanes, laneCount, limits);
  return lanes;
}

/**
 * The speed limits count repeats of one pitch, but two hand positions meeting at
 * a bar line can put different pitches on one lane, and one thumb then has to
 * play them all. The note that would make the run too long steps aside, the way
 * its pitch went.
 */
function breakLaneRuns(hits: Slot[], lanes: number[][], laneCount: number, limits: SpeedLimits): void {
  let run = 1;
  for (let k = 1; k < hits.length; k++) {
    const same = hits[k].t - hits[k - 1].t < limits.jackGap && lanes[k].join() === lanes[k - 1].join();
    run = same ? run + 1 : 1;
    if (run <= limits.maxRepeat || lanes[k].length > 1) continue;
    const lane = lanes[k][0];
    const up = hits[k].root >= hits[k - 1].root ? lane + 1 : lane - 1;
    lanes[k] = [up >= 0 && up < laneCount ? up : 2 * lane - up];
    run = 1;
  }
}

/** Bass lanes: hand positions planned over the whole song (`bassPositions.ts`). */
function monoLanes(hits: Slot[], laneCount: number, phase: number, patterns?: PatternBars): number[][] {
  const home = homeLane(hits, laneCount, true);
  return bassPositions(hits, laneCount, home, phase, patterns).map((lane) => [lane]);
}

/** Longest transcribed note starting at t, 0 when there is none. */
function writtenLength(events: SourceEvent[], t: number): number {
  let longest = 0;
  for (const e of events) if (Math.abs(e.onset - t) <= 0.07) longest = Math.max(longest, (e.offset ?? e.onset) - e.onset);
  return longest;
}

/** Steps 3-5: slots -> playable strikes. */
export function finishPitched(
  slots: Slot[],
  f: Features,
  pcm: Float32Array,
  events: SourceEvent[],
  grid: Grid,
  profile: Profile,
  phase: number,
  laneCount: number,
  patterns?: PatternBars,
  /** Per grid line: true in a calm section (`calmLines`). */
  calm?: readonly boolean[],
  /** Bass: notes only the second transcriber heard, used to name a pitch. */
  witness: readonly SourceEvent[] = [],
): Strike[] {
  if (calm) for (const s of slots) s.calm = calm[s.i];
  // Compared over an 8th at most, so what follows is mostly left out.
  const same = profile.fretted ? soundComparer(pcm, grid.period / 2) : undefined;
  const alike: Alike | undefined = same && ((a, b) => same(a.t, b.t));
  // Guitar: jitter is taken off the 16th lines first, so repeats are compared without it.
  const attacks = profile.fretted ? attackShare(f, profile.attackMix, events) : undefined;
  const strength = attacks && ((t: number) => attacks.peak(t).share);
  if (strength && events.length) dropStraySixteenths(slots, strength, hasSecondOpinion(events));
  const places = unifyRepeats(slots, phase, profile, patterns, alike);
  if (strength && events.length && hasSecondOpinion(events)) dropLoneCopies(places, strength);

  let last = -99;
  for (const s of slots) {
    if (!s.on) continue;
    if (s.i - last < profile.minSlotGap) s.on = false;
    else last = s.i;
  }

  const sorted = [...events].sort((a, b) => a.onset - b.onset);
  let hits = slots.filter((s) => s.on);
  for (const s of hits) {
    if (s.root < 0) s.root = harmony(sorted, s.t, profile).root;
    // No transcription at all for this stem: listen for the pitch instead.
    if (s.root < 0 && !events.length && !profile.mono) s.root = estimatePitch(pcm, s.t);
  }
  // Bass: also where the transcription exists but missed this note.
  if (profile.mono) fillBassPitches(hits, witness, (t) => estimatePitch(pcm, t));
  // Guitar: a note neither model wrote takes the pitch heard in the audio, so a
  // missed passage still moves along the highway instead of sitting on one lane.
  // Autocorrelation cannot tell a chord from a note, so it never makes one.
  const second = profile.fretted ? [...witness].sort((a, b) => a.onset - b.onset) : [];
  if (profile.fretted && events.length) {
    for (const h of hits) {
      if (h.root >= 0) continue;
      // Switched on by a repeated bar: the second model may still have written it.
      const other = witnessedStroke(second, h.t);
      if (other) h.root = other.root;
      else h.byEar = true;
    }
    fillBassPitches(hits, [], (t) => estimatePitch(pcm, t));
  }
  if (profile.chords === 'none') hits.forEach((h) => (h.chord = false));
  const tempo = localPeriods(grid.beats, grid.period);
  if (profile.mono) {
    limitSpeed(slots, phase, patterns, BASS_CHART_LIMITS, tempo);
    hits = hits.filter((s) => s.on);
  } else if (profile.limits) {
    limitSpeed(slots, phase, patterns, profile.limits, tempo);
    hits = hits.filter((s) => s.on);
  }
  // Guitar chords are voiced on the notes that survived: a pickup that was
  // thinned away must not cost the stab after it its chord.
  if (profile.chords === 'power') {
    decideVoicedChords(hits, lowStabs(hits));
    strumsOnly(hits, attackShare(f, profile.attackMix, events));
    if (strength) {
      restrikesAlike(hits, strength);
      copiesAlike(places, hits);
    }
  }
  if (profile.keys) decidePianoChords(hits, phase, patterns);
  const lanes = profile.mono
    ? monoLanes(hits, laneCount, phase, patterns)
    : profile.fretted
      ? frettedLanes(hits, laneCount, phase, profile.limits!, patterns)
      : profile.keys
        ? pianoLanes(hits, laneCount, phase, homeLane(hits.map((h) => ({ ...h, chord: false })), laneCount, true), patterns)
        : assignLanes(hits, laneCount, profile.centredLanes);

  // Sustains are measured in beats of the passage they sit in.
  const periodAt = (s: Slot) => tempo[s.i >> 2] ?? grid.period;

  /** How long note `s` is still heard, up to `gap` later (s). */
  const ringOf = (s: Slot, gap: number, period: number, floor: number) => {
    const c = Math.round(s.t * FPS);
    const ref = maxIn(f.rms, c, c + 10).v;
    let j = c + 4;
    let quiet = 0;
    const stop = Math.min(f.rms.length, Math.round((s.t + Math.min(gap, 12 * period)) * FPS));
    for (; j < stop; j++) {
      quiet = f.rms[j] < ref * floor ? quiet + 1 : 0;
      if (quiet > 5) break;
    }
    return (j - quiet) / FPS - s.t;
  };

  // Piano: the released key ends the note, however long the pedal or another
  // hand keeps the stem ringing. Needs key releases; without them the audio decides.
  if (profile.keys && events.some((e) => (e.offset ?? e.onset) > e.onset)) {
    return pianoSustains(hits, lanes, {
      laneCount,
      phase,
      patterns,
      period: periodAt,
      ring: (k) => {
        const period = periodAt(hits[k]);
        return ringOf(hits[k], (hits[k + 1]?.t ?? hits[k].t + 16 * period) - hits[k].t, period, KEY_RING_FLOOR);
      },
    });
  }

  if (profile.fretted) {
    return guitarSustains(hits, lanes, {
      laneCount,
      lines: grid.lines,
      phase,
      patterns,
      holdGapBeats: profile.holdGapBeats,
      period: (k) => periodAt(hits[k]),
      ring: (k, gap, floor = profile.ringFloor) => ringOf(hits[k], gap, periodAt(hits[k]), floor),
      // A note only the second model wrote brings its release with it. The ring
      // must still be heard, as for any written sustain.
      written: (k) => writtenLength(sorted, hits[k].t) || writtenLength(second, hits[k].t),
      chordRing: (k) => {
        const { t, root } = hits[k];
        const first = strokeAt(sorted, t);
        const stroke = first.length ? first : strokeAt(second, t);
        const length = (e: SourceEvent) => (e.offset ?? e.onset) - e.onset;
        return {
          low: Math.max(0, ...stroke.filter((e) => e.pitch === root).map(length)),
          all: stroke.length ? Math.min(...stroke.map(length)) : 0,
        };
      },
      carriedOver: (k, sec) =>
        sorted.some((e) => e.onset < hits[k].t - 0.07 && (e.offset ?? e.onset) >= hits[k].t + sec),
    });
  }

  // Bass: the sustain is the note as played (`bassSustains.ts`).
  if (profile.mono) {
    const struck = (t: number) => attackAt(f, t, profile);
    return bassSustains(hits, lanes, {
      lines: grid.lines,
      phase,
      patterns,
      holdGapBeats: profile.holdGapBeats,
      holdMinBeats: profile.holdMinBeats,
      ringFloor: profile.ringFloor,
      period: (k) => periodAt(hits[k]),
      ring: (k, gap, floor) => ringOf(hits[k], gap, periodAt(hits[k]), floor),
      events: dropBassOvertones(sorted),
      struck,
    });
  }

  return hits.map((s, k) => {
    const period = periodAt(s);
    const next = hits[k + 1]?.t ?? s.t + 16 * period;
    const gap = next - s.t;
    let len = 0;
    if (gap >= period * profile.holdGapBeats) {
      const ring = ringOf(s, gap, period, profile.ringFloor);
      const room = gap - period * 0.25;
      const fillsGap = ring >= Math.min(gap * 0.85, period * 6);
      if (fillsGap && ring >= period * profile.holdMinBeats) len = Math.min(ring, room, 11 * period);
      if (len < period * 0.65) len = 0;
      // A long written note that is heard ringing is held even when a rest follows.
      if (!len && profile.eventAssist) {
        const both = Math.min(ring, writtenLength(sorted, s.t));
        if (both >= period * 1.2) len = Math.min(both, room, 11 * period);
        if (len < period * 0.65) len = 0;
      }
    }
    return { t: s.t, lanes: lanes[k], len, chord: lanes[k].length > 1 };
  });
}
