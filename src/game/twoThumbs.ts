/**
 * Two-thumb playability pass, run on finished charts. It never adds, removes,
 * moves or re-lanes a note:
 *   - 1 or 2 notes on a beat line stay separate; 3+ are barred into two groups.
 *   - While one thumb holds a sustain, every note on a later line is barred
 *     into one group for the free thumb. The bar may cross the held lane.
 *   - A sustain that would need a third thumb (or sits in the lane the next
 *     note needs) is shortened, or becomes a tap if too little would be left.
 */
import { enforceMobileGroupLimit } from './engine/chords';
import { getEffectiveLane } from './engine/lanes';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER } from './types';

/** Time a thumb needs between letting go of a sustain and its next note. */
export const THUMB_RELEASE_SEC = 0.07;
/** Shorter than this is not worth holding. */
const MIN_HOLD_SEC = 0.2;
const SAME_LINE_SEC = 0.005;

interface Touch {
  notes: ChartNote[];
  end: number;
}

const endOf = (n: ChartNote) => n.spotTime + (n.type === 'hold' ? n.length : 0);

export function enforceTwoThumbs(notes: readonly ChartNote[], nativeLaneCount: LaneCount): ChartNote[] {
  // A sustain cut to a tap by a later line may have been the reason for an
  // earlier bar, so run until nothing changes (holds only ever shrink).
  let result = barAndTrim(notes, nativeLaneCount);
  for (;;) {
    const next = barAndTrim(result, nativeLaneCount);
    if (next.every((n, i) => n.length === result[i].length && n.chordId === result[i].chordId)) return next;
    result = next;
  }
}

function barAndTrim(notes: readonly ChartNote[], nativeLaneCount: LaneCount): ChartNote[] {
  const result = enforceMobileGroupLimit(notes, 2, SAME_LINE_SEC).sort(
    (a, b) => a.spotTime - b.spotTime || a.lane - b.lane
  );
  // Collisions are judged in the 4-lane view, where neighbouring lanes can merge.
  const lane = (n: ChartNote) => getEffectiveLane(n.lane, 4, nativeLaneCount);
  let held: Touch[] = [];

  for (let i = 0; i < result.length; ) {
    const time = result[i].spotTime;
    const line: ChartNote[] = [];
    while (i < result.length && result[i].spotTime - time <= SAME_LINE_SEC) line.push(result[i++]);

    const incoming = new Map<string, ChartNote[]>();
    for (const n of line) {
      const key = n.chordId ?? n.id;
      const group = incoming.get(key);
      if (group) group.push(n);
      else incoming.set(key, [n]);
    }

    held = held.filter((h) => h.end > time - THUMB_RELEASE_SEC + 1e-6);
    const lanes = new Set(line.map(lane));
    for (;;) {
      let victim = held.findIndex((h) => h.notes.some((n) => lanes.has(lane(n))));
      if (victim < 0) {
        // One thumb is busy and stays busy: the other takes the line as one bar.
        if (held.length === 1 && incoming.size > 1 && held[0].end > time + 1e-3) {
          const chordId = `${line[0].stem}_hold_${line[0].id}`;
          for (const n of line) n.chordId = chordId;
          incoming.clear();
          incoming.set(chordId, line);
        }
        if (held.length + incoming.size <= 2 || held.length === 0) break;
        // Let go of the sustain that was closest to finishing anyway.
        victim = held.reduce((best, h, k) => (h.end < held[best].end ? k : best), 0);
      }
      for (const n of held[victim].notes) {
        const room = time - THUMB_RELEASE_SEC - n.spotTime;
        if (n.type !== 'hold' || n.length <= room) continue;
        if (room >= MIN_HOLD_SEC) {
          n.length = Number(room.toFixed(4));
        } else {
          n.type = 'tap';
          n.length = 0;
        }
      }
      held.splice(victim, 1);
    }

    for (const group of incoming.values()) {
      const end = Math.max(...group.map(endOf));
      if (end > time) held.push({ notes: group, end });
    }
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
