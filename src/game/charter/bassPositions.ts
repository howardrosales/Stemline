/**
 * Bass lanes, planned over the whole song the way a hand charter places them.
 *
 * A "hand position" says which lane each pitch of a bar sits on. It is always in
 * pitch order, so inside a position a higher note can never be further left.
 * A bar with more pitches than the highway can show is cut into half bars, then
 * beats (the hand moves on the beat, never in the middle of one).
 *
 * The positions are then chosen together, not bar by bar:
 *   1. the same note carried over a bar line stays on its lane;
 *   2. a line going up goes right (down, left) over the bar line too;
 *   3. a note both bars play (the root) stays put;
 *   4. two different notes look different, leaps look wider than steps;
 *   5. the same notes always take the same lanes (repeats are identical);
 *   6. a riff moved to another root keeps its shape;
 *   7. low notes sit left and high notes right, as far as the rest allows.
 * After a long rest the hand is free to move, so rules 1-3 weigh less.
 *
 * Nothing is added, removed or moved in time. It needs only pitch, the grid
 * line and the bar lines, so it works on any kind of music.
 */
import type { PatternBars } from './common';

export interface PositionNote {
  /** 16th grid line (four to a beat). */
  i: number;
  /** Time (s). */
  t: number;
  /** midi pitch, -1 unknown */
  root: number;
}

/** Cost of a change of pitch that does not move: fast, and with a beat to see it. */
const STALL_FAST = 9;
const STALL_SLOW = 8;
/** Joins between hand positions. */
const JUMP_SAME_NOTE = 7;
const WRONG_WAY = 10;
const STALL_JOIN = 4;
const ANCHOR = 4;
/**
 * Two pitches of one position on one lane. A whole step or less may share to
 * keep the root still; a wider pair only when there are more pitches than lanes
 * (`NEVER` otherwise: no other rule can buy it).
 */
const SHARED = 1.5;
const NEVER = 1000;
const STEP_SEMITONES = 2;
const REGISTER = 0.4;
const SHAPE = 0.7;
/** Fast trade between two notes on one thumb: only ever breaks a tie. */
const ONE_THUMB = 0.2;
const FAST_SEC = 0.17;
const PASSES = 6;

interface Segment {
  from: number;
  to: number;
  /** Distinct pitches, low to high. */
  set: number[];
  key: string;
}

interface Position {
  set: number[];
  segments: number[];
  candidates: number[][];
  /** Cost inside the segments, per candidate. */
  inner: number[];
  /** Positions with the same intervals on other roots. */
  mates: Position[];
  chosen: number;
}

/** Every pitch-ordered way to put `count` pitches on the lanes; lanes may be shared. */
function monotone(count: number, lanes: number, from = 0): number[][] {
  if (!count) return [[]];
  const out: number[][] = [];
  for (let l = from; l < lanes; l++) for (const tail of monotone(count - 1, lanes, l)) out.push([l, ...tail]);
  return out;
}

/**
 * Can these notes be shown as one hand position? Either every pitch gets a lane,
 * or the extra ones are a step or less from a neighbour they never trade with.
 */
function fitsOnePosition(set: readonly number[], played: readonly number[], lanes: number): boolean {
  let extra = set.length - lanes;
  if (extra <= 0) return true;
  if (extra > 2) return false;
  for (let k = 0; k + 1 < set.length && extra > 0; k++) {
    const [a, b] = [set[k], set[k + 1]];
    if (b - a > 2) continue;
    const trades = played.some((p, i) => i > 0 && ((p === a && played[i - 1] === b) || (p === b && played[i - 1] === a)));
    if (trades) continue;
    extra -= 1;
    k += 1;
  }
  return extra <= 0;
}

function segmentsOf(
  notes: readonly PositionNote[],
  pitches: readonly number[],
  lanes: number,
  phase: number,
  patterns?: PatternBars,
): Segment[] {
  const length = patterns?.length ?? 16;
  const starts = patterns?.starts ?? [];
  const origin = starts[0] ?? phase * 4;
  /** First grid line of the bar holding line `i`; pickups and odd bars count as their own. */
  const barStart = (i: number): number => {
    let b = starts.length - 1;
    while (b >= 0 && starts[b] > i) b--;
    const base = b < 0 ? origin : starts[b];
    return base + Math.floor((i - base) / length) * length;
  };

  const out: Segment[] = [];
  const cut = (from: number, to: number, start: number, lines: number): void => {
    if (from >= to) return;
    const played = pitches.slice(from, to);
    const set = [...new Set(played)].sort((a, b) => a - b);
    const beats = Math.floor(lines / 4);
    if (beats < 2 || fitsOnePosition(set, played, lanes)) {
      out.push({ from, to, set, key: set.join(',') });
      return;
    }
    const half = Math.floor(beats / 2) * 4;
    let mid = from;
    while (mid < to && notes[mid].i < start + half) mid++;
    cut(from, mid, start, half);
    cut(mid, to, start + half, lines - half);
  };

  for (let from = 0, to = 1; to <= notes.length; to++) {
    const start = barStart(notes[from].i);
    if (to < notes.length && barStart(notes[to].i) === start) continue;
    cut(from, to, start, length);
    from = to;
  }
  return out;
}

/** One lane per note, in the order given. `notes` are in time order. */
export function bassPositions(
  notes: readonly PositionNote[],
  laneCount: number,
  /** The lane a pitch belongs on by its height in the whole part. */
  home: (pitch: number) => number,
  phase: number,
  patterns?: PatternBars,
): number[] {
  if (!notes.length) return [];
  // A note with no known pitch repeats the one before it.
  let known = notes.find((n) => n.root >= 0)?.root ?? -1;
  const pitches = notes.map((n) => (known = n.root >= 0 ? n.root : known));
  const segments = segmentsOf(notes, pitches, laneCount, phase, patterns);

  /** Cost of the notes inside one segment. */
  const innerCost = (s: Segment, map: readonly number[]): number => {
    const lane = (k: number) => map[s.set.indexOf(pitches[k])];
    let cost = 0;
    for (let k = s.from + 1; k < s.to; k++) {
      const interval = pitches[k] - pitches[k - 1];
      if (!interval) continue;
      const d = lane(k) - lane(k - 1);
      const fast = notes[k].i - notes[k - 1].i < 4;
      if (!d) cost += fast ? STALL_FAST : STALL_SLOW;
      else if (Math.abs(interval) >= 7 && Math.abs(d) < 2) cost += 0.6;
      else if (Math.abs(interval) <= 2 && Math.abs(d) > 1) cost += 0.4;
      const sameThumb = (lane(k) < laneCount / 2) === (lane(k - 1) < laneCount / 2);
      if (d && sameThumb && notes[k].t - notes[k - 1].t < FAST_SEC) cost += ONE_THUMB;
    }
    // Where the whole hand sits, not each finger: a shape is never squashed
    // against an edge because its notes are all high (or low) for this song.
    let off = 0;
    s.set.forEach((p, n) => (off += p >= 0 ? map[n] - home(p) : 0));
    cost += REGISTER * Math.abs(off);
    s.set.forEach((p, n) => {
      if (n && map[n] === map[n - 1]) {
        cost += s.set.length > laneCount || p - s.set[n - 1] <= STEP_SEMITONES ? SHARED : NEVER;
      }
    });
    return cost;
  };

  const positions = new Map<string, Position>();
  segments.forEach((s, index) => {
    let pos = positions.get(s.key);
    if (!pos) {
      const candidates = monotone(s.set.length, laneCount);
      pos = { set: s.set, segments: [], candidates, inner: candidates.map(() => 0), mates: [], chosen: -1 };
      positions.set(s.key, pos);
    }
    pos.segments.push(index);
    const p = pos;
    p.candidates.forEach((map, c) => (p.inner[c] += innerCost(s, map)));
  });

  const shapes = new Map<string, Position[]>();
  for (const pos of positions.values()) {
    if (pos.set.length < 2) continue;
    const shape = pos.set.map((p) => p - pos.set[0]).join(',');
    const list = shapes.get(shape) ?? [];
    list.push(pos);
    shapes.set(shape, list);
  }
  for (const list of shapes.values()) for (const pos of list) pos.mates = list.filter((m) => m !== pos);

  /** Cost of moving from segment `a` (on `ma`) into segment `b` (on `mb`). */
  const joinCost = (a: Segment, ma: readonly number[], b: Segment, mb: readonly number[]): number => {
    const k = b.from;
    const [p1, p2] = [pitches[k - 1], pitches[k]];
    const [l1, l2] = [ma[a.set.indexOf(p1)], mb[b.set.indexOf(p2)]];
    const beats = (notes[k].i - notes[k - 1].i) / 4;
    const weight = beats <= 1 ? 1 : beats <= 2 ? 0.7 : 0.3;
    let cost = 0;
    if (p1 === p2) {
      if (l1 !== l2) cost += JUMP_SAME_NOTE + Math.abs(l1 - l2);
    } else {
      const d = (l2 - l1) * Math.sign(p2 - p1);
      if (d === 0) cost += STALL_JOIN;
      else if (d < 0) cost += WRONG_WAY - d;
    }
    let anchors = 0;
    a.set.forEach((p, n) => {
      const m = b.set.indexOf(p);
      if (m >= 0 && ma[n] !== mb[m]) anchors += 1;
    });
    return (cost + ANCHOR * Math.min(2, anchors)) * weight;
  };

  const shapeCost = (pos: Position, map: readonly number[]): number => {
    let seen = 0;
    let differ = 0;
    for (const mate of pos.mates) {
      if (mate.chosen < 0) continue;
      const other = mate.candidates[mate.chosen];
      seen += 1;
      if (map.some((l, n) => l - map[0] !== other[n] - other[0])) differ += 1;
    }
    return seen ? (SHAPE * pos.segments.length * differ) / seen : 0;
  };

  const owner = segments.map((s) => positions.get(s.key)!);
  const mapOf = (index: number): number[] | undefined => owner[index].candidates[owner[index].chosen];

  // First pass, left to right: the best position given the one before it.
  segments.forEach((s, index) => {
    const pos = owner[index];
    if (pos.chosen >= 0) return;
    const before = index ? mapOf(index - 1) : undefined;
    let best = 0;
    let bestCost = Infinity;
    pos.candidates.forEach((map, c) => {
      let cost = pos.inner[c] / pos.segments.length + shapeCost(pos, map) / pos.segments.length;
      if (before) cost += joinCost(segments[index - 1], before, s, map);
      if (cost < bestCost - 1e-9) {
        best = c;
        bestCost = cost;
      }
    });
    pos.chosen = best;
  });

  // Then each position is reconsidered with every place it is used, until stable.
  for (let pass = 0; pass < PASSES; pass++) {
    let moved = false;
    for (const pos of positions.values()) {
      const total = (c: number): number => {
        const map = pos.candidates[c];
        let cost = pos.inner[c] + shapeCost(pos, map);
        for (const index of pos.segments) {
          if (index) {
            const before = owner[index - 1] === pos ? map : mapOf(index - 1)!;
            cost += joinCost(segments[index - 1], before, segments[index], map);
          }
          // A join into the same position was counted from its other side.
          if (index + 1 < segments.length && owner[index + 1] !== pos) {
            cost += joinCost(segments[index], map, segments[index + 1], mapOf(index + 1)!);
          }
        }
        return cost;
      };
      let best = pos.chosen;
      let bestCost = total(best);
      for (let c = 0; c < pos.candidates.length; c++) {
        const cost = total(c);
        if (cost < bestCost - 1e-9) {
          best = c;
          bestCost = cost;
        }
      }
      if (best !== pos.chosen) {
        pos.chosen = best;
        moved = true;
      }
    }
    if (!moved) break;
  }

  const out: number[] = [];
  segments.forEach((s, index) => {
    const map = mapOf(index)!;
    for (let k = s.from; k < s.to; k++) out.push(map[s.set.indexOf(pitches[k])]);
  });
  return out;
}
