/**
 * Piano lanes, planned one bar at a time the way a hand charter writes them.
 * The two thumbs are the two hands: low is left, high is right.
 *
 *   - the line follows the keys: up goes right, down goes left, the same key
 *     stays put, a leap looks wider than a step;
 *   - two different keys do not share a lane while there is another to take;
 *     a run that reaches the edge wraps round and carries on;
 *   - a chord is part of that line: its right-hand lane is where its top note
 *     sits, so the melody reads straight through chords and single notes;
 *   - a chord puts one thumb on each side, higher chords further right, and a
 *     full two-hand hit takes the widest shape;
 *   - a bar that comes back is written once and copied.
 *
 * It needs only pitch, time and the bar lines, so it works on any kind of music.
 * Nothing is added, removed or moved in time.
 */
import type { PatternBars } from './common';
import type { Slot } from './pitched';

/** Notes closer together than this are a fast passage (s). */
const FAST_SEC = 0.17;
/** After this long without a note the hand may start anywhere (16ths). */
const REST_SIXTEENTHS = 8;

/** Cost of the same key moving to another lane, per lane. */
const SAME_KEY_MOVES = 2.5;
/** Cost of a different key staying on the lane: in a fast passage, otherwise. */
const STACK_FAST = 5;
const STACK = 3;
/** Cost of moving against the pitch: wrapping round at an edge, otherwise. */
const WRAP = 1.5;
const WRONG_WAY = 4;
/** Cost per lane of a step drawn too wide, or a leap drawn too narrow. */
const SIZE = 0.3;
/** Semitones from which an interval is drawn as a leap (a fifth). */
const LEAP = 7;
/** Cost per lane away from where this pitch lives in the part's range. */
const REGISTER = 0.35;
/** Cost per shape away from where this chord's height puts it. */
const HEIGHT = 1.2;
/** Fast pair of different keys left to one thumb. */
const ONE_THUMB = 0.3;
/** A key that comes back after one other note and does not return to its lane. */
const NO_RETURN = 1;
/** A chord already written that takes another shape. */
const NEW_SHAPE = 2;

/** One thumb on each side, low to high. */
const SHAPES = { 4: [[0, 2], [1, 2], [1, 3]], 5: [[0, 3], [1, 3], [1, 4]] } as const;
/** Both hands full: the widest shape there is. */
const WIDE = { 4: [0, 3], 5: [0, 4] } as const;

interface State {
  lanes: readonly number[];
  /** What this choice costs whatever comes before or after it. */
  own: number;
}

/** Cost of going from note `a` on `x` to note `b` on `y`. */
function move(a: Slot, x: readonly number[], b: Slot, y: readonly number[], laneCount: number): number {
  if (b.i - a.i >= REST_SIXTEENTHS) return 0;
  // The top of a chord and a single note are read the same way: the melody.
  const from = x[x.length - 1];
  const to = y[y.length - 1];
  const lanes = to - from;
  const pitch = a.root < 0 || b.root < 0 ? 0 : b.root - a.root;
  const fast = (b.struck ?? b.t) - (a.struck ?? a.t) < FAST_SEC;
  let cost = 0;
  if (!pitch) {
    cost = SAME_KEY_MOVES * Math.abs(lanes);
    // The same chord again is the same shape.
    if (x.length === 2 && y.length === 2 && a.low === b.low) cost += SAME_KEY_MOVES * Math.abs(y[0] - x[0]);
  } else if (!lanes) {
    cost = fast ? STACK_FAST : STACK;
  } else if (Math.sign(lanes) !== Math.sign(pitch)) {
    const edge = pitch > 0 ? from === laneCount - 1 : from === 0;
    cost = edge ? WRAP : WRONG_WAY;
  } else {
    cost = SIZE * Math.abs(Math.abs(lanes) - (Math.abs(pitch) >= LEAP ? 2 : 1));
  }
  if (fast && pitch && y.length === 1 && x.length === 1 && from < laneCount / 2 === to < laneCount / 2) {
    cost += ONE_THUMB;
  }
  return cost;
}

/**
 * The cheapest lanes for one bar. Two notes of memory, so that a key which
 * comes back after one other note (an Alberti bass, a trill) returns home.
 */
function solve(
  bar: readonly Slot[],
  states: readonly State[][],
  before: readonly [Slot, readonly number[]] | null,
  laneCount: number,
): (readonly number[])[] {
  type Path = { cost: number; picks: number[] };
  let paths = new Map<string, Path>();
  states[0].forEach((s, j) => {
    const join = before ? move(before[0], before[1], bar[0], s.lanes, laneCount) : 0;
    paths.set(`-,${j}`, { cost: s.own + join, picks: [j] });
  });
  for (let k = 1; k < bar.length; k++) {
    const next = new Map<string, Path>();
    for (const path of paths.values()) {
      const p = path.picks[k - 1];
      states[k].forEach((s, j) => {
        let cost = path.cost + s.own + move(bar[k - 1], states[k - 1][p].lanes, bar[k], s.lanes, laneCount);
        if (k > 1 && bar[k].root >= 0 && bar[k].root === bar[k - 2].root && s.lanes.length === 1) {
          const home = states[k - 2][path.picks[k - 2]].lanes;
          if (home[home.length - 1] !== s.lanes[0]) cost += NO_RETURN;
        }
        const key = `${p},${j}`;
        const known = next.get(key);
        if (!known || cost < known.cost - 1e-9) next.set(key, { cost, picks: [...path.picks, j] });
      });
    }
    paths = next;
  }
  let best: Path | undefined;
  for (const path of paths.values()) if (!best || path.cost < best.cost - 1e-9) best = path;
  return best!.picks.map((j, k) => states[k][j].lanes);
}

/**
 * Lanes for every piano note: one lane for a single note, two for a chord.
 * `home` is the lane a pitch belongs on by its place in the part's range.
 */
export function pianoLanes(
  hits: readonly Slot[],
  laneCount: number,
  phase: number,
  home: (pitch: number) => number,
  patterns?: PatternBars,
): number[][] {
  if (!hits.length) return [];
  const size = laneCount >= 5 ? 5 : 4;
  const shapes = SHAPES[size];

  // Where a chord's height puts it among the shapes.
  const byRange = (pitch: number) => Math.round((home(pitch) / (laneCount - 1)) * (shapes.length - 1));
  // Chords under a high melody all sit at the bottom of the part's range and
  // would share one shape. Then they are ranked among themselves, so a chord
  // change is still a move of the thumbs.
  const tops = [...new Set(hits.filter((h) => h.chord && h.root >= 0).map((h) => h.root))].sort((a, b) => a - b);
  const flat = tops.length > 1 && new Set(tops.map(byRange)).size === 1;
  const heightOf = (pitch: number) =>
    pitch < 0 ? 1 : flat ? Math.round((tops.indexOf(pitch) / (tops.length - 1)) * (shapes.length - 1)) : byRange(pitch);

  /** The shape each chord (top and bottom key) was first written with. */
  const used = new Map<string, string>();
  const chordOf = (h: Slot) => `${h.root}:${h.low}`;

  const statesOf = (h: Slot): State[] => {
    if (!h.chord) {
      const at = h.root < 0 ? 1 : home(h.root);
      return Array.from({ length: laneCount }, (_, lane) => ({ lanes: [lane], own: REGISTER * Math.abs(lane - at) }));
    }
    if (h.full) return [{ lanes: WIDE[size], own: 0 }];
    const want = heightOf(h.root);
    const was = used.get(chordOf(h));
    return shapes.map((lanes, n) => ({
      lanes,
      own: HEIGHT * Math.abs(n - want) + (was !== undefined && was !== lanes.join() ? NEW_SHAPE : 0),
    }));
  };

  // Bars: the song's own, else fours from `phase`. Pickups count as their own.
  const length = patterns?.length ?? 16;
  const starts = patterns?.starts ?? [];
  const barOf = (i: number): { id: string; at: number } => {
    let b = starts.length - 1;
    while (b >= 0 && starts[b] > i) b--;
    const origin = b >= 0 ? starts[b] : (starts[0] ?? phase * 4);
    const n = Math.floor((i - origin) / length);
    return { id: `${b}:${n}`, at: i - origin - n * length };
  };

  const written = new Map<string, (readonly number[])[]>();
  const out: number[][] = [];
  let before: [Slot, readonly number[]] | null = null;
  for (let from = 0; from < hits.length; ) {
    const { id } = barOf(hits[from].i);
    let to = from + 1;
    while (to < hits.length && barOf(hits[to].i).id === id) to++;
    const bar = hits.slice(from, to);
    const key = bar
      .map((h) => `${barOf(h.i).at}:${h.root}${h.chord ? `c${h.low}${h.full ? 'w' : ''}` : ''}`)
      .join(' ');
    let lanes = written.get(key);
    if (!lanes) {
      lanes = solve(bar, bar.map(statesOf), before, laneCount);
      written.set(key, lanes);
    }
    lanes.forEach((l, k) => {
      if (bar[k].chord && !used.has(chordOf(bar[k]))) used.set(chordOf(bar[k]), l.join());
      out.push([...l]);
    });
    before = [bar[bar.length - 1], lanes[lanes.length - 1]];
    from = to;
  }
  return out;
}
