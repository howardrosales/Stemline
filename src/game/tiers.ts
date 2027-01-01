/**
 * Harder arrangements of a finished chart, unlocked by mastering the one below.
 *
 *   1 Standard  the chart exactly as made
 *   2 Encore    more of the notes that are really played, some two-thumb accents
 *   3 Virtuoso  faster runs, more accents, big barred chords, taps over sustains
 *
 * Rules that keep it musical and fair on a phone:
 *   - Every note of the tier below stays where it was: nothing learned is lost.
 *   - A new note must be a real onset of that instrument (analysis.json or the
 *     demo's own score), sit on the song's 16th grid, and fall where the part is
 *     already playing. Nothing is invented and nothing is random.
 *   - Each bar grows in proportion to what it had, more in a chorus and less in
 *     a bridge, so the shape of the song survives.
 *   - Hard ceilings on note spacing, notes per second and run length. A chart
 *     already at a ceiling is left alone.
 *   - Bass, guitar and piano keep their hand position: an added note takes the
 *     lane its pitch already has in that bar (a guitar chord is read by its lowest
 *     string; an added piano note by its top key), or is left out.
 *   - Never more than two touch targets at once: the two-thumb pass runs last.
 */
import { inQuiet } from './edgeGate';
import { getEffectiveLane } from './engine';
import { BASS_LIMITS, cleanBassEvents, dropBassOvertones } from './charter/bass';
import {
  BASS_HANDS_REVISION,
  DRUM_KIT_REVISION,
  HAND_DRUMS_REVISION,
  PIANO_KEYS_REVISION,
} from './charter/charterVersion';
import { readDrumKit } from './charter/drumKit';
import { highTomTest } from './charter/drumHands';
import { drumLanes, eventKind } from './charter/drums';
import { DRUM_LIMITS, drumThumbs } from './charter/drumPlayability';
import type { SourceEvent } from './charter/common';
import { STROKE_SEC } from './charter/guitar';
import { melodyNote } from './charter/piano';
import { gridLines, swingOf } from './charter/feel';
import { enforceTwoThumbs, THUMB_RELEASE_SEC } from './twoThumbs';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, SongSection, StemId } from './types';

export type Tier = 1 | 2 | 3;
export type TierEvents = Partial<Record<StemId, SourceEvent[]>>;

export const TIERS: readonly Tier[] = [1, 2, 3];
export const TIER_NAMES: Record<Tier, string> = { 1: 'Standard', 2: 'Encore', 3: 'Virtuoso' };
export const TIER_COLORS: Record<Tier, string> = { 1: '#F4F2ED', 2: '#63D9C9', 3: '#FFD86B' };
export const TIER_BLURBS: Record<Tier, string> = {
  1: 'The chart as made.',
  2: 'More of the played notes and two-thumb accents.',
  3: 'Fast runs, barred chords and taps over sustains.',
};

export interface TierRules {
  /** Targets compared with Standard. */
  growth: number;
  /** Closest two onsets may come (s). */
  minGap: number;
  /** Most onsets per second, over any 4 s and over any 1 s. */
  sustained: number;
  burst: number;
  /** Most notes in a row closer together than FAST_SEC. */
  maxRun: number;
  /** Two-thumb accents, as a share of Standard's targets. */
  accentShare: number;
  /** Room a thumb needs either side of an accent (s). */
  accentGap: number;
  /** Big barred chords on chorus downbeats. */
  bigChords: boolean;
  /** Taps with one thumb while the other holds. */
  tapsOverHolds: boolean;
}

export const TIER_RULES: Record<2 | 3, TierRules> = {
  2: {
    growth: 1.3, minGap: 0.19, sustained: 3.8, burst: 5, maxRun: 2,
    accentShare: 0.08, accentGap: 0.3, bigChords: false, tapsOverHolds: false,
  },
  3: {
    growth: 1.62, minGap: 0.12, sustained: 5.5, burst: 7, maxRun: 4,
    accentShare: 0.14, accentGap: 0.25, bigChords: true, tapsOverHolds: true,
  },
};

/** Onsets closer than this count towards a run, and should alternate thumbs. */
export const FAST_SEC = 0.17;
/** A tier is only offered when it adds at least this much. */
const MIN_EXTRA = 6;
const MIN_EXTRA_SHARE = 0.07;

const SAME_LINE_SEC = 0.005;
const SNAP_SEC = 0.045;

const SECTION_WEIGHT: Record<SongSection['label'], number> = {
  chorus: 1.35, inst: 1.15, 'pre-chorus': 1.1, verse: 0.9,
  bridge: 0.65, intro: 0.6, outro: 0.6, silence: 0,
};

/* ------------------------------- song helpers ------------------------------ */

interface Line {
  t: number;
  /** 0 = beat, 2 = eighth, 1 and 3 = sixteenth. */
  sub: number;
  downbeat: boolean;
}

interface Grid {
  lines: Line[];
  lineTimes: number[];
  beatSec: number;
  barStarts: number[];
}

function buildGrid(song: HighwaySong): Grid {
  const beats = [...song.beats].sort((a, b) => a - b);
  const beatSec = 60 / Math.max(40, song.bpm || 120);
  const downbeats = [...song.downbeats].sort((a, b) => a - b);
  const lines: Line[] = [];
  // The same feel Standard was charted on, read back from its own notes, so a
  // note added to a shuffle lands on the swung "and" rather than the straight one.
  const swing = swingOf(SPATIAL_STEM_ORDER.flatMap((s) => song.stems[s].map((n) => n.spotTime)), beats);
  const times = gridLines(beats, beatSec, swing);
  let d = 0;
  for (let i = 0; i < beats.length; i++) {
    while (d < downbeats.length && downbeats[d] < beats[i] - 0.06) d++;
    const downbeat = d < downbeats.length && Math.abs(downbeats[d] - beats[i]) <= 0.06;
    for (let sub = 0; sub < 4; sub++) {
      lines.push({ t: times[i * 4 + sub], sub, downbeat: downbeat && sub === 0 });
    }
  }
  const barStarts = downbeats.length ? downbeats : beats.filter((_, i) => i % 4 === 0);
  return { lines, lineTimes: lines.map((l) => l.t), beatSec, barStarts };
}

/** Index of the last value <= t + slack, or -1. */
function lastAtOrBefore(values: readonly number[], t: number, slack = 0): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] <= t + slack) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function sectionAt(song: HighwaySong, t: number): SongSection['label'] {
  for (const s of song.sections) if (t >= s.start - 0.05 && t < s.end - 0.05) return s.label;
  return 'verse';
}

/* ----------------------------- the stem so far ----------------------------- */

interface Onset {
  t: number;
  notes: ChartNote[];
}

function onsetsOf(notes: readonly ChartNote[]): Onset[] {
  const out: Onset[] = [];
  for (const n of [...notes].sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane)) {
    const last = out[out.length - 1];
    if (last && n.spotTime - last.t <= SAME_LINE_SEC) last.notes.push(n);
    else out.push({ t: n.spotTime, notes: [n] });
  }
  return out;
}

/** Index of the first onset at or after `t`. */
function firstFrom(onsets: readonly Onset[], t: number): number {
  let lo = 0;
  let hi = onsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (onsets[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Would one more onset at `t` break the speed ceilings? */
function tooBusy(onsets: readonly Onset[], t: number, rules: TierRules): boolean {
  const over = (width: number, limit: number): boolean => {
    const max = Math.floor(limit * width + 1e-6);
    let i = firstFrom(onsets, t - width + 1e-6);
    // Every window of `width` seconds that would contain the new onset.
    for (let start = i; ; start++) {
      const from = start < onsets.length && onsets[start].t < t ? onsets[start].t : t;
      while (i < onsets.length && onsets[i].t < from) i++;
      let count = 1;
      for (let k = i; k < onsets.length && onsets[k].t < from + width; k++) count++;
      if (count > max) return true;
      if (from === t) return false;
    }
  };
  if (over(1, rules.burst) || over(4, rules.sustained)) return true;

  const at = firstFrom(onsets, t);
  let run = 1;
  let prev = t;
  for (let i = at - 1; i >= 0 && prev - onsets[i].t < FAST_SEC; i--) {
    run++;
    prev = onsets[i].t;
  }
  prev = t;
  for (let i = at; i < onsets.length && onsets[i].t - prev < FAST_SEC; i++) {
    run++;
    prev = onsets[i].t;
  }
  return run > rules.maxRun;
}

interface Held {
  start: number;
  end: number;
  lanes: number[];
}

const effective = (lane: number, native: LaneCount) => getEffectiveLane(lane, 4, native);
/**
 * The pad a note is struck on in the 4-lane view. Drums keep a fixed pad per
 * piece (only the crash joins the tom), so hi-hat never counts as the snare.
 */
const shownLane = (stem: StemId, lane: number, native: LaneCount) =>
  stem === 'drums' ? Math.min(lane, 3) : effective(lane, native);
/** Which thumb a lane belongs to on the 4-lane view. */
const thumb = (lane: number, native: LaneCount) => (effective(lane, native) < 2 ? 0 : 1);

/* -------------------------------- candidates ------------------------------- */

interface Candidate {
  t: number;
  line: Line;
  /** Loudness relative to this part's median note. */
  velocity: number;
  /** Distinct pitches or drum pieces struck here. */
  voices: number;
  pitch: number | null;
  classes: number[];
}

/**
 * Transcribed onsets that fall on the song's grid, one per grid line. The pitch
 * is the loudest note's; 'low' takes the lowest string of that stroke and 'top'
 * the melody key (what a guitar or piano note's lane is laid out by).
 */
function candidatesFor(
  events: readonly SourceEvent[],
  grid: Grid,
  voice?: 'low' | 'top',
  voiced = true
): Candidate[] {
  if (!events.length || !grid.lines.length) return [];
  const { lineTimes } = grid;
  const reach = Math.min(SNAP_SEC, (grid.beatSec / 4) * 0.45);
  const velocities = events.map((e) => e.velocity ?? 80).sort((a, b) => a - b);
  const median = velocities[velocities.length >> 1] || 80;
  const byLine = new Map<number, SourceEvent[]>();
  for (const e of events) {
    if (!Number.isFinite(e.onset)) continue;
    const i = lastAtOrBefore(lineTimes, e.onset);
    for (const k of [i, i + 1]) {
      if (k < 0 || k >= lineTimes.length || Math.abs(lineTimes[k] - e.onset) > reach) continue;
      const list = byLine.get(k);
      if (list) list.push(e);
      else byLine.set(k, [e]);
      break;
    }
  }
  return [...byLine.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([k, list]) => {
      const line = grid.lines[k];
      const loudest = list.reduce((a, b) => ((b.velocity ?? 80) > (a.velocity ?? 80) ? b : a));
      const drift = loudest.onset - line.t;
      // Loudest first: an added drum note takes the piece that leads the hit.
      const classes = [
        ...new Set(
          [...list]
            .sort((a, b) => (b.velocity ?? 80) - (a.velocity ?? 80))
            .flatMap((e) => (e.class === undefined ? [] : [e.class]))
        ),
      ];
      const pitches = [...new Set(list.flatMap((e) => (e.pitch === undefined ? [] : [e.pitch])))];
      return {
        t: Number((line.t + Math.max(-0.02, Math.min(0.02, drift))).toFixed(4)),
        line,
        velocity: (loudest.velocity ?? 80) / median,
        voices: Math.max(1, classes.length || pitches.length),
        pitch:
          (voice === 'low'
            ? lowestString(list, loudest.onset)
            : voice === 'top'
              ? topKey(list, loudest.onset, voiced)
              : loudest.pitch) ?? null,
        classes,
      };
    });
}

/** Melody key struck with the note at `onset`. */
function topKey(events: readonly SourceEvent[], onset: number, voiced: boolean): number | undefined {
  const pitches = events.flatMap((e) =>
    e.pitch !== undefined && Math.abs(e.onset - onset) <= STROKE_SEC ? [e.pitch] : []
  );
  return pitches.length ? melodyNote(pitches, voiced) : undefined;
}

/** Lowest pitch struck with the note at `onset`. */
function lowestString(events: readonly SourceEvent[], onset: number): number | undefined {
  const pitches = events.flatMap((e) =>
    e.pitch !== undefined && Math.abs(e.onset - onset) <= STROKE_SEC ? [e.pitch] : []
  );
  return pitches.length ? Math.min(...pitches) : undefined;
}

/* ---------------------------------- lanes ---------------------------------- */

function drumLane(cls: number, native: LaneCount, isHighTom: (cls: number) => boolean): number | null {
  const kind = eventKind(cls);
  if (!kind) return null;
  // A high tom sits on the hi-hat's pad, as in Standard.
  return drumLanes(native)[kind === 'tom' && isHighTom(cls) ? 'hat' : kind];
}

/**
 * The lane for a new single note: between its neighbours, leaning with the
 * pitch, never a fast repeat on one lane, and on the other thumb when fast.
 * Null when no lane is comfortable.
 */
function pickLane(
  c: Candidate,
  stem: StemId,
  onsets: readonly Onset[],
  blocked: ReadonlySet<number>,
  native: LaneCount,
  pitchRank: (pitch: number) => number,
  fillerDrum: boolean,
  isHighTom: (cls: number) => boolean
): number | null {
  const at = firstFrom(onsets, c.t);
  const prev = onsets[at - 1];
  const next = onsets[at];
  const near = [prev, next].filter((o): o is Onset => Boolean(o));

  const cost = (lane: number): number => {
    const eff = shownLane(stem, lane, native);
    if (blocked.has(effective(lane, native))) return Infinity;
    let total = 0;
    for (const o of near) {
      const gap = Math.abs(o.t - c.t);
      // A drum added by a harder tier obeys the same one-thumb spacing as Standard.
      if (
        stem === 'drums' &&
        gap < DRUM_LIMITS.sameThumbGap - 1e-6 &&
        drumThumbs(o.notes.map((n) => n.lane)) & drumThumbs([lane])
      ) {
        return Infinity;
      }
      const same = o.notes.some((n) => shownLane(stem, n.lane, native) === eff);
      if (same && gap < FAST_SEC + 0.03) return Infinity;
      if (same && gap < 0.3) total += 2;
      if (gap < FAST_SEC + 0.04 && o.notes.every((n) => thumb(n.lane, native) === thumb(lane, native))) {
        total += 3;
      }
    }
    return total;
  };

  if (stem === 'drums') {
    // A drum keeps its lane: take the piece that was hit, or nothing.
    const order: Array<number> = c.classes.flatMap((cls) => {
      const lane = drumLane(cls, native, isHighTom);
      return lane === null ? [] : [lane];
    });
    if (!order.length && fillerDrum) order.push(drumLanes(native).hat);
    const ok = order.find((lane) => cost(lane) < Infinity);
    return ok ?? null;
  }

  const before = prev ? prev.notes[0].lane : (native - 1) / 2;
  const after = next ? next.notes[0].lane : before;
  const span = prev && next ? next.t - prev.t : 0;
  const between = span > 0 ? before + (after - before) * ((c.t - prev!.t) / span) : before;
  const ideal = c.pitch === null ? between : (between + pitchRank(c.pitch) * (native - 1)) / 2;

  let best: number | null = null;
  let bestCost = Infinity;
  for (let lane = 0; lane < native; lane++) {
    const total = cost(lane) + Math.abs(lane - ideal);
    if (total < bestCost) {
      best = lane;
      bestCost = total;
    }
  }
  return best;
}

interface Anchor {
  t: number;
  pitch: number;
  lane: number;
}

/**
 * The lane for an added bass or guitar note: the one its pitch already has nearby in the
 * bar, so the hand position survives. A new pitch goes between its lower and
 * higher neighbours. Null (no note) rather than move a note off its lane.
 */
function bassLane(
  c: Candidate,
  pitch: number,
  anchors: readonly Anchor[],
  onsets: readonly Onset[],
  blocked: ReadonlySet<number>,
  native: LaneCount
): number | null {
  if (!anchors.length) return null;
  const nearest = (list: readonly Anchor[]) =>
    list.reduce((a, b) => (Math.abs(b.t - c.t) < Math.abs(a.t - c.t) ? b : a));
  const same = anchors.filter((a) => a.pitch === pitch);
  let lane: number;
  if (same.length) {
    lane = nearest(same).lane;
  } else {
    const lo = Math.max(0, ...anchors.filter((a) => a.pitch < pitch).map((a) => a.lane + 1));
    const hi = Math.min(native - 1, ...anchors.filter((a) => a.pitch > pitch).map((a) => a.lane - 1));
    const close = anchors.reduce((a, b) => (Math.abs(b.pitch - pitch) < Math.abs(a.pitch - pitch) ? b : a));
    if (lo <= hi) lane = Math.max(lo, Math.min(hi, close.lane + Math.sign(pitch - close.pitch)));
    else if (Math.abs(close.pitch - pitch) <= 2) lane = close.lane;
    else return null;
  }
  const eff = effective(lane, native);
  if (blocked.has(eff)) return null;
  // One thumb plays a lane: no longer fast run on it than Standard allows.
  let run = 1;
  for (const step of [-1, 1]) {
    let prev = c.t;
    for (let i = firstFrom(onsets, c.t) + (step < 0 ? -1 : 0); i >= 0 && i < onsets.length; i += step) {
      const o = onsets[i];
      if (Math.abs(o.t - prev) >= FAST_SEC || !o.notes.some((n) => effective(n.lane, native) === eff)) break;
      run++;
      prev = o.t;
    }
  }
  return run > BASS_LIMITS.maxRepeat ? null : lane;
}

/** A lane for the other thumb, mirrored across the highway where possible. */
function partnerLane(lane: number, native: LaneCount): number | null {
  const side = thumb(lane, native);
  const lanes = Array.from({ length: native }, (_, i) => i).filter((l) => thumb(l, native) !== side);
  const mirror = native - 1 - lane;
  lanes.sort((a, b) => Math.abs(a - mirror) - Math.abs(b - mirror));
  return lanes[0] ?? null;
}

/* --------------------------------- arrange --------------------------------- */

function arrangeStem(
  stem: StemId,
  standard: readonly ChartNote[],
  previous: readonly ChartNote[],
  events: readonly SourceEvent[],
  song: HighwaySong,
  grid: Grid,
  tier: 2 | 3
): ChartNote[] {
  if (standard.length === 0) return [...previous];
  const rules = TIER_RULES[tier];
  const native = song.nativeLaneCount ?? 5;
  // A bass line is one note at a time: overtones are neither notes nor accents.
  const trust = (song.chartRevision ?? 0) >= BASS_HANDS_REVISION;
  // And hear the same pieces in it (`drumKit.ts`).
  const kitRead = stem === 'drums' && (song.chartRevision ?? 0) >= DRUM_KIT_REVISION;
  const played =
    stem === 'bass'
      ? dropBassOvertones(cleanBassEvents(events, trust))
      : kitRead
        ? readDrumKit(events, grid.barStarts, grid.beatSec)
        : events;
  const fretted = stem === 'guitar';
  const keys = stem === 'piano';
  // Read piano voicings the way this song's Standard chart was made.
  const voiced = (song.chartRevision ?? 0) >= PIANO_KEYS_REVISION;
  const candidates = candidatesFor(played, grid, fretted ? 'low' : keys ? 'top' : undefined, voiced);
  // Read the kit the way this song's Standard drum chart was made.
  const handDrums = (song.chartRevision ?? 0) >= HAND_DRUMS_REVISION;
  const isHighTom = stem === 'drums' && handDrums ? highTomTest(played) : () => false;
  const byLine = new Map(candidates.map((c) => [c.line, c]));

  const notes = previous.map((n) => ({ ...n }));
  const onsets = onsetsOf(notes);
  const standardOnsets = onsetsOf(standard);
  const held: Held[] = notes
    .filter((n) => n.type === 'hold' && n.length > 0)
    .map((n) => ({ start: n.spotTime, end: n.spotTime + n.length, lanes: [effective(n.lane, native)] }));

  const pitches = events.flatMap((e) => (e.pitch === undefined ? [] : [e.pitch])).sort((a, b) => a - b);
  const pitchRank = (p: number) =>
    pitches.length > 1 ? Math.max(0, lastAtOrBefore(pitches, p)) / (pitches.length - 1) : 0.5;

  const first = standardOnsets[0].t;
  const last = standardOnsets[standardOnsets.length - 1].t;
  const from = Math.max(song.bounds?.start ?? 0, first - grid.beatSec);
  const to = Math.min(song.bounds?.end ?? song.duration, last + grid.beatSec);

  /** Is the part really playing here? Guards against bleed in the transcription. */
  const playing = (t: number) => {
    // Intros and outros: added notes obey the same proof as Standard ones.
    if (inQuiet(song.bounds?.quiet, stem, t)) return false;
    const i = firstFrom(standardOnsets, t);
    const reach = grid.beatSec * 2;
    return [standardOnsets[i - 1], standardOnsets[i]].some((o) => o && Math.abs(o.t - t) <= reach);
  };

  let seq = 0;
  const makeNote = (t: number, lane: number): ChartNote => ({
    id: `${stem}_x${tier}_${++seq}`,
    stem,
    spotTime: t,
    lane,
    type: 'tap',
    length: 0,
  });

  /** Lanes under a sustain at `t`, or null when no tap may go there at all. */
  const holdState = (t: number): Set<number> | null => {
    const blocked = new Set<number>();
    let groups = 0;
    for (const h of held) {
      // Just after a sustain the thumb is still coming back up.
      if (t < h.start - 0.02 || t > h.end + THUMB_RELEASE_SEC + 0.03) continue;
      if (!rules.tapsOverHolds) return null;
      // Only the middle of a sustain: not as it is struck or let go.
      if (t < h.start + 0.22 || t > h.end - 0.15) return null;
      groups++;
      for (const lane of h.lanes) {
        blocked.add(lane);
        // The holding thumb cannot reach its other lane either.
        blocked.add(lane ^ 1);
      }
    }
    return groups > 1 ? null : blocked;
  };

  const room = (t: number, gap: number) => {
    const i = firstFrom(onsets, t);
    return (
      (!onsets[i - 1] || t - onsets[i - 1].t >= gap) && (!onsets[i] || onsets[i].t - t >= gap)
    );
  };

  const barOf = (t: number) => Math.max(0, lastAtOrBefore(grid.barStarts, t, 0.07));

  /* Bass and guitar: where each pitch already sits, bar by bar. */
  const anchors = new Map<number, Anchor[]>();
  const addAnchor = (t: number, pitch: number, lane: number) => {
    const bar = barOf(t);
    const list = anchors.get(bar);
    if (list) list.push({ t, pitch, lane });
    else anchors.set(bar, [{ t, pitch, lane }]);
  };
  if (stem === 'bass' || fretted || keys) {
    const pitched = played.filter((e) => e.pitch !== undefined).sort((a, b) => a.onset - b.onset);
    const times = pitched.map((e) => e.onset);
    // Guitar reads its single notes: the Standard ones and those an earlier tier
    // added. Chords keep fixed shapes and a two-thumb accent is no hand position.
    const charted = new Set(standard.map((n) => n.id));
    const positions = fretted || keys
      ? [
          ...onsetsOf(standard).filter((o) => o.notes.length === 1),
          ...onsetsOf(previous).filter((o) => o.notes.length === 1 && !charted.has(o.notes[0].id)),
        ]
      : onsetsOf(previous);
    for (const o of positions) {
      // Notes sit on the attack, which can lead or trail the written onset.
      const i = lastAtOrBefore(times, o.t);
      const e = [pitched[i], pitched[i + 1]]
        .filter((x) => x && Math.abs(x.onset - o.t) <= 0.07)
        .sort((a, b) => Math.abs(a.onset - o.t) - Math.abs(b.onset - o.t))[0];
      if (!e) continue;
      if (fretted) addAnchor(o.t, lowestString(pitched, e.onset)!, o.notes[0].lane);
      else if (keys) addAnchor(o.t, topKey(pitched, e.onset, voiced)!, o.notes[0].lane);
      else for (const n of o.notes) addAnchor(n.spotTime, e.pitch!, n.lane);
    }
  }

  /* Accents first: they are the musical high points and are few. */
  const targetBase = standard.length;
  const extraWanted = Math.round(targetBase * (rules.growth - 1)) - (previous.length - standard.length);
  let accentsLeft = Math.min(
    Math.max(0, extraWanted),
    Math.round(targetBase * rules.accentShare) - (tier === 3 ? Math.round(targetBase * TIER_RULES[2].accentShare) : 0)
  );

  const accents = onsets
    .flatMap((o) => {
      if (o.t < from || o.t > to || o.notes.some((n) => n.type === 'hold')) return [];
      const i = lastAtOrBefore(grid.lineTimes, o.t, 0.05);
      const line = grid.lines[i];
      if (!line || Math.abs(line.t - o.t) > 0.07 || line.sub !== 0) return [];
      const c = byLine.get(line);
      const label = sectionAt(song, o.t);
      const lifted = label === 'chorus' || label === 'pre-chorus';
      const strong = c ? c.velocity >= 1.05 || c.voices >= 2 : false;
      // An accent needs a musical reason: a bar's first beat that is loud,
      // full or in a chorus, or a thick hit anywhere on the beat.
      if (!(line.downbeat ? lifted || strong : strong && c!.voices >= 2)) return [];
      const score =
        (line.downbeat ? 1 : 0) + (lifted ? 0.8 : 0) + (c ? c.velocity * 0.6 + Math.min(3, c.voices) * 0.3 : 0);
      return [{ o, c, score, label }];
    })
    .sort((a, b) => b.score - a.score || a.o.t - b.o.t);

  const accentedBars = new Set<number>();
  const bigBars: number[] = [];
  for (const { o, c, label } of accents) {
    if (accentsLeft <= 0) break;
    const bar = barOf(o.t);
    if (accentedBars.has(bar)) continue;
    const i = firstFrom(onsets, o.t - SAME_LINE_SEC);
    const clear =
      (!onsets[i - 1] || o.t - onsets[i - 1].t >= rules.accentGap) &&
      (!onsets[i + 1] || onsets[i + 1].t - o.t >= rules.accentGap) &&
      held.every((h) => o.t < h.start - SAME_LINE_SEC || o.t > h.end + THUMB_RELEASE_SEC + 0.03);
    if (!clear) continue;

    if (o.notes.length === 1) {
      const own = o.notes[0].lane;
      let lane = partnerLane(own, native);
      if (stem === 'drums') {
        // Only a second drum that was really hit, preferably for the other thumb.
        const others = (c?.classes ?? [])
          .map((cls) => drumLane(cls, native, isHighTom))
          .filter((l): l is number => l !== null && shownLane(stem, l, native) !== shownLane(stem, own, native));
        // Hand-charted drums never put both pads of a hit on one side.
        lane = others.find((l) => drumThumbs([l]) !== drumThumbs([own])) ?? (handDrums ? null : others[0]) ?? null;
      }
      if (lane === null) continue;
      const added = makeNote(o.notes[0].spotTime, lane);
      notes.push(added);
      o.notes.push(added);
    } else if (
      rules.bigChords &&
      o.notes.length === 2 &&
      label === 'chorus' &&
      bigBars.every((b) => Math.abs(b - bar) >= 4)
    ) {
      // A third note beside one of the two: the two-thumb pass bars that pair,
      // giving a chord bar for one thumb and a single for the other.
      const taken = new Set(o.notes.map((n) => effective(n.lane, native)));
      const lane = Array.from({ length: native }, (_, l) => l).find(
        (l) => !taken.has(effective(l, native)) && o.notes.some((n) => Math.abs(n.lane - l) === 1)
      );
      if (lane === undefined) continue;
      const added = makeNote(o.notes[0].spotTime, lane);
      notes.push(added);
      o.notes.push(added);
      bigBars.push(bar);
    } else {
      continue;
    }
    accentedBars.add(bar);
    accentsLeft--;
  }

  /* Then the played notes, bar by bar in proportion to what each bar had. */
  const count = (list: readonly ChartNote[]) => {
    const out = new Map<number, number>();
    for (const n of list) out.set(barOf(n.spotTime), (out.get(barOf(n.spotTime)) ?? 0) + 1);
    return out;
  };
  const standardPerBar = count(standard);
  const nowPerBar = count(notes);

  const usedLines = new Set<Line>();
  const byBar = new Map<number, Array<Candidate & { score: number }>>();
  for (const c of candidates) {
    if (c.t < from || c.t > to || c.velocity < 0.5 || !playing(c.t)) continue;
    const label = sectionAt(song, c.t);
    if (label === 'silence') continue;
    const metric = c.line.downbeat ? 4 : c.line.sub === 0 ? 3 : c.line.sub === 2 ? 2 : 1;
    const bar = barOf(c.t);
    const list = byBar.get(bar) ?? [];
    list.push({ ...c, score: metric + Math.min(1.5, c.velocity) });
    byBar.set(bar, list);
  }

  let carry = 0;
  for (const bar of [...standardPerBar.keys()].sort((a, b) => a - b)) {
    const had = standardPerBar.get(bar)!;
    const label = sectionAt(song, (grid.barStarts[bar] ?? 0) + grid.beatSec);
    const want = had * (rules.growth - 1) * SECTION_WEIGHT[label];
    carry += want - ((nowPerBar.get(bar) ?? had) - had);
    if (carry < 1) continue;
    const list = (byBar.get(bar) ?? []).sort((a, b) => b.score - a.score || a.t - b.t);
    for (const c of list) {
      if (carry < 1) break;
      if (usedLines.has(c.line) || !room(c.t, rules.minGap)) continue;
      const blocked = holdState(c.t);
      if (!blocked) continue;
      if (blocked.size && !room(c.t, 0.24)) continue;
      if (tooBusy(onsets, c.t, rules)) continue;
      // Guitar or piano with nothing charted to go by in this bar is placed freely.
      const hand = c.pitch !== null && (stem === 'bass' || ((fretted || keys) && anchors.has(bar)));
      const lane = hand
        ? bassLane(c, c.pitch!, anchors.get(bar) ?? [], onsets, blocked, native)
        : pickLane(c, stem, onsets, blocked, native, pitchRank, false, isHighTom);
      if (lane === null) continue;
      const added = makeNote(c.t, lane);
      notes.push(added);
      if (c.pitch !== null && (stem === 'bass' || fretted || keys)) addAnchor(c.t, c.pitch, lane);
      onsets.splice(firstFrom(onsets, c.t), 0, { t: c.t, notes: [added] });
      usedLines.add(c.line);
      carry -= 1;
    }
    // A bar with nothing left to add does not save its share for later.
    carry = Math.min(carry, 1);
  }

  return enforceTwoThumbs(notes, native);
}

function arrange(song: HighwaySong, previous: HighwaySong, events: TierEvents, tier: 2 | 3): HighwaySong {
  const grid = buildGrid(song);
  const stems = { ...previous.stems };
  for (const stem of SPATIAL_STEM_ORDER) {
    stems[stem] = arrangeStem(
      stem, song.stems[stem], previous.stems[stem], events[stem] ?? [], song, grid, tier
    );
  }
  return { ...song, tier, stems };
}

const total = (song: HighwaySong) => SPATIAL_STEM_ORDER.reduce((n, s) => n + song.stems[s].length, 0);

function worthIt(harder: HighwaySong, easier: HighwaySong): boolean {
  const extra = total(harder) - total(easier);
  return extra >= Math.max(MIN_EXTRA, total(easier) * MIN_EXTRA_SHARE);
}

export interface Arrangements {
  /** Tiers this song has, always starting with Standard. */
  songs: Partial<Record<Tier, HighwaySong>>;
  available: Tier[];
}

const cache = new WeakMap<HighwaySong, Arrangements>();

/** Every arrangement of `song`. The same chart object always gives the same result. */
export function arrangements(song: HighwaySong, events: () => TierEvents): Arrangements {
  let out = cache.get(song);
  if (out) return out;
  out = { songs: { 1: song }, available: [1] };
  const source = events();
  const encore = arrange(song, song, source, 2);
  if (worthIt(encore, song)) {
    out.songs[2] = encore;
    out.available.push(2);
    const virtuoso = arrange(song, encore, source, 3);
    if (worthIt(virtuoso, encore)) {
      out.songs[3] = virtuoso;
      out.available.push(3);
    }
  }
  cache.set(song, out);
  return out;
}
