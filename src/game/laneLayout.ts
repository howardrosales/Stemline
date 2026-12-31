/**
 * Shows a chart at the other lane count the way a hand-made reduction would,
 * instead of squeezing lane numbers together.
 *
 *   5 -> 4  each bar picks the hand position that keeps the melody moving
 *   4 -> 5  each bar spreads out so the middle lane is played too
 *   chords  keep one fixed shape per chord: [0,2][1,3][2,4] <-> [0,1][1,2][2,3]
 *   drums   keep one fixed lane per drum
 *
 * No note is added, removed or moved in time, and ids are unchanged. Repeated
 * bars always come out identical, because a bar's layout depends only on itself.
 */
import { stepAside } from './charter/bass';
import { BASS_HANDS_REVISION } from './charter/charterVersion';
import { enforceTwoThumbs, THUMB_RELEASE_SEC } from './twoThumbs';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from './types';

const SAME_LINE_SEC = 0.005;

/** 5 -> 4: which neighbouring pair shares a lane, in order of preference. */
const REDUCE: ReadonlyArray<readonly number[]> = [
  [0, 1, 2, 3, 3],
  [0, 0, 1, 2, 3],
  [0, 1, 1, 2, 3],
  [0, 1, 2, 2, 3],
];

function groupLines(notes: readonly ChartNote[]): ChartNote[][] {
  const sorted = [...notes].sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);
  const lines: ChartNote[][] = [];
  for (const note of sorted) {
    const line = lines[lines.length - 1];
    if (line && note.spotTime - line[0].spotTime <= SAME_LINE_SEC) line.push(note);
    else lines.push([note]);
  }
  return lines;
}

function barIndex(downbeats: readonly number[], time: number): number {
  if (downbeats.length === 0) return Math.floor(time / 2);
  let lo = 0;
  let hi = downbeats.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    // Notes sit on the audio attack, which can lead the bar line slightly.
    if (downbeats[mid] <= time + 0.07) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Fewest places where two different frets in a row would land on one lane. */
function reduceMap(bar: ChartNote[][]): readonly number[] {
  let best = REDUCE[0];
  let bestCost = Infinity;
  for (const map of REDUCE) {
    let cost = 0;
    for (let i = 0; i < bar.length; i++) {
      const line = bar[i];
      if (line.length > 1 && new Set(line.map((n) => map[n.lane])).size < line.length) cost += 10;
      const prev = bar[i - 1];
      if (prev && prev.length === 1 && line.length === 1) {
        const a = prev[0].lane;
        const b = line[0].lane;
        if (a !== b && map[a] === map[b]) cost += 1;
      }
    }
    if (cost < bestCost) {
      best = map;
      bestCost = cost;
    }
  }
  return best;
}

/** Order-preserving 4 -> 5 spread of the single notes in one bar. */
function expandMap(bar: ChartNote[][]): readonly number[] {
  const count = [0, 0, 0, 0];
  for (const line of bar) if (line.length === 1) count[line[0].lane] += 1;
  if (count[3] === 0) return [0, 1, 2, 3];
  if (count[0] === 0) return [1, 2, 3, 4];
  // Both edges in use: the busier inner lane takes the middle.
  return count[1] >= count[2] ? [0, 2, 3, 4] : [0, 1, 2, 4];
}

/** Target lanes (ascending input order) for one beat line. */
function lineLanes(
  line: ChartNote[],
  map: readonly number[],
  from: LaneCount,
  to: LaneCount,
  drums: boolean
): number[] {
  if (!drums && line.length === 2) {
    const [a, b] = [line[0].lane, line[1].lane];
    if (from === 5 && b - a === 2) return [a, a + 1];
    if (from === 4 && b - a === 1) return [a, a + 2];
  }
  const lanes = line.map((n) => map[n.lane]);
  // Keep chord members on separate lanes while there is room for them. Drums stay
  // on their pad: tom + crash share one on 4 lanes, and one tap hits both.
  if (!drums && lanes.length <= to) {
    for (let i = 1; i < lanes.length; i++) if (lanes[i] <= lanes[i - 1]) lanes[i] = lanes[i - 1] + 1;
    for (let i = lanes.length - 1, max = to - 1; i >= 0; i--, max--) lanes[i] = Math.min(lanes[i], max);
  }
  return lanes.map((l) => Math.max(0, Math.min(to - 1, l)));
}

export function relaneNotes(
  notes: readonly ChartNote[],
  from: LaneCount,
  to: LaneCount,
  stem: StemId,
  downbeats: readonly number[],
  /** Bass: break up fast runs that only exist because two lanes merged. */
  noJacks = false
): ChartNote[] {
  const inRange = notes.map((n) => ({ ...n, lane: Math.max(0, Math.min(from - 1, n.lane)) }));
  const drums = stem === 'drums';
  const bars = new Map<number, ChartNote[][]>();
  for (const line of groupLines(inRange)) {
    const key = barIndex(downbeats, line[0].spotTime);
    const bar = bars.get(key);
    if (bar) bar.push(line);
    else bars.set(key, [line]);
  }

  const out: ChartNote[] = [];
  let held: Array<{ lane: number; end: number }> = [];
  for (const bar of bars.values()) {
    const map = drums
      ? from === 5
        ? REDUCE[0]
        : [0, 1, 2, 3]
      : from === 5
        ? reduceMap(bar)
        : expandMap(bar);
    for (const line of bar) {
      const time = line[0].spotTime;
      held = held.filter((h) => h.end > time - THUMB_RELEASE_SEC);
      const lanes = lineLanes(line, map, from, to, drums);
      const taken = new Set(held.map((h) => h.lane));
      line.forEach((note, i) => {
        let lane = lanes[i];
        // A lane under a running sustain is busy: take the nearest free one.
        for (let d = 1; !drums && taken.has(lane) && d < to; d++) {
          const free = [lanes[i] + d, lanes[i] - d].find((l) => l >= 0 && l < to && !taken.has(l));
          if (free !== undefined) lane = free;
        }
        taken.add(lane);
        out.push({ ...note, lane });
        if (note.type === 'hold') held.push({ lane, end: time + note.length });
      });
    }
  }
  if (noJacks && stem === 'bass') {
    // `out` is in time order, one note per line: a bass line is monophonic.
    const before = new Map(inRange.map((n) => [n.id, n.lane]));
    const lanes = stepAside(
      out.map((n) => ({ t: n.spotTime })),
      out.map((n) => n.lane),
      to,
      (k) => before.get(out[k].id)! >= before.get(out[k - 1].id)!
    );
    lanes.forEach((lane, k) => (out[k].lane = lane));
  }
  return enforceTwoThumbs(out, to);
}

const sources = new WeakMap<HighwaySong, HighwaySong>();
const views = new WeakMap<HighwaySong, HighwaySong>();

/**
 * The song as it should be played on `laneCount` lanes. The same input always
 * returns the same object, and switching back returns the original chart.
 */
export function laneView(song: HighwaySong, laneCount: LaneCount): HighwaySong {
  const source = sources.get(song) ?? song;
  const native = source.nativeLaneCount ?? 5;
  if (native === laneCount) return source;
  let view = views.get(source);
  if (!view) {
    const stems = { ...source.stems };
    const noJacks = (source.chartRevision ?? 0) >= BASS_HANDS_REVISION;
    for (const stem of SPATIAL_STEM_ORDER) {
      stems[stem] = relaneNotes(source.stems[stem], native, laneCount, stem, source.downbeats, noJacks);
    }
    view = { ...source, nativeLaneCount: laneCount, stems };
    views.set(source, view);
    sources.set(view, source);
  }
  return view;
}
