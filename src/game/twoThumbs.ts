/**
 * Two-thumb playability pass, run on finished charts. Every note is one press.
 * It never adds, moves or re-lanes a note:
 *   - A beat line keeps at most two lanes: sustains first, then the widest pair.
 *   - While one thumb holds a sustain, a later line keeps one lane, clear of the
 *     held one.
 *   - A sustain is shortened (or becomes a tap) only when nothing else works:
 *     a third thumb would be needed, or every next note sits on its lane.
 */
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER } from './types';

/** Time a thumb needs between letting go of a sustain and its next note. */
export const THUMB_RELEASE_SEC = 0.07;
/** Shorter than this is not worth holding. */
const MIN_HOLD_SEC = 0.2;
const SAME_LINE_SEC = 0.005;

const endOf = (n: ChartNote) => n.spotTime + (n.type === 'hold' ? n.length : 0);
const isHold = (n: ChartNote) => n.type === 'hold' && n.length > 0;

/** The notes of `line` on at most two lanes: sustains, then the widest, then the higher. */
function twoLanes(line: readonly ChartNote[]): ChartNote[] {
  const lanes = Array.from(new Set(line.map((n) => n.lane))).sort((a, b) => a - b);
  if (lanes.length <= 2) return [...line];
  const holds = (lane: number) => (line.some((n) => n.lane === lane && isHold(n)) ? 1 : 0);
  let best = [lanes[0], lanes[1]];
  let bestScore = -1;
  for (let i = 0; i < lanes.length; i++) {
    for (let j = i + 1; j < lanes.length; j++) {
      const [a, b] = [lanes[i], lanes[j]];
      const score = (holds(a) + holds(b)) * 10000 + (b - a) * 100 + b;
      if (score > bestScore) {
        best = [a, b];
        bestScore = score;
      }
    }
  }
  return line.filter((n) => best.includes(n.lane));
}

/** The one note the free thumb takes: a sustain, else the farthest from the held lane. */
function oneNote(line: readonly ChartNote[], heldLane: number): ChartNote {
  const score = (n: ChartNote) => (isHold(n) ? 10000 : 0) + Math.abs(n.lane - heldLane) * 100 + n.lane;
  return line.reduce((best, n) => (score(n) > score(best) ? n : best));
}

/**
 * `_nativeLaneCount` is kept for callers: lanes are judged as charted, because
 * the other lane count is laid out (and passed through here) by `laneLayout.ts`.
 */
export function enforceTwoThumbs(notes: readonly ChartNote[], _nativeLaneCount?: LaneCount): ChartNote[] {
  const sorted = notes.map((n) => ({ ...n })).sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane);
  const result: ChartNote[] = [];
  let held: ChartNote[] = [];

  for (let i = 0; i < sorted.length; ) {
    const time = sorted[i].spotTime;
    const line: ChartNote[] = [];
    while (i < sorted.length && sorted[i].spotTime - time <= SAME_LINE_SEC) line.push(sorted[i++]);

    const stillDown = (n: ChartNote) => isHold(n) && endOf(n) > time - THUMB_RELEASE_SEC + 1e-6;
    /** Runs on past this line, so its thumb cannot come up for it. */
    const runsOn = (n: ChartNote) => endOf(n) > time + 1e-3;
    const clashes = (n: ChartNote) => line.some((m) => m.lane === n.lane);

    let keep: ChartNote[];
    for (;;) {
      held = held.filter(stillDown);

      if (held.length === 1 && runsOn(held[0])) {
        const heldLane = held[0].lane;
        const clear = line.filter((n) => n.lane !== heldLane);
        if (clear.length > 0) {
          keep = [oneNote(clear, heldLane)];
          break;
        }
      }

      keep = twoLanes(line);
      let victim = held.find(clashes);
      if (!victim) {
        if (held.length === 0) break;
        if (held.length === 1 && new Set(keep.map((n) => n.lane)).size === 1) break;
        // Let go of the sustain that was closest to finishing anyway.
        victim = held.reduce((best, h) => (endOf(h) < endOf(best) ? h : best));
      }

      const room = time - THUMB_RELEASE_SEC - victim.spotTime;
      if (victim.length > room) {
        if (room >= MIN_HOLD_SEC) {
          victim.length = Number(room.toFixed(4));
        } else {
          victim.type = 'tap';
          victim.length = 0;
        }
      }
      // Done with this one for this line, whatever is left of it.
      held = held.filter((h) => h !== victim);
    }

    result.push(...keep);
    held.push(...keep.filter(isHold));
  }

  return result;
}

export function makeTwoThumbPlayable(song: HighwaySong): HighwaySong {
  const stems = { ...song.stems };
  for (const stem of SPATIAL_STEM_ORDER) {
    stems[stem] = enforceTwoThumbs(stems[stem], song.nativeLaneCount ?? 5);
  }
  return { ...song, stems };
}
