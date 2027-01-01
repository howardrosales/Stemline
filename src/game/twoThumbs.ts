/**
 * Two-thumb playability pass, run on finished charts. It never adds, removes,
 * moves or re-lanes a note:
 *   - 1 or 2 notes on a beat line stay separate; 3+ are barred into two groups.
 *   - While one thumb holds a sustain, every note on a later line is barred
 *     into one group for the free thumb. The bar may lie over the held lane:
 *     the free thumb presses another of its lanes and the whole bar is hit.
 *   - A held chord of two becomes one barred hold when later notes need the
 *     other thumb.
 *   - A sustain is shortened (or becomes a tap) only when nothing else works:
 *     a third thumb would be needed, every next note sits on its lane, or a new
 *     sustain starts on it.
 */
import { enforceMobileGroupLimit } from './engine/chords';
import { ChartNote, HighwaySong, LaneCount, SPATIAL_STEM_ORDER } from './types';

/** Time a thumb needs between letting go of a sustain and its next note. */
export const THUMB_RELEASE_SEC = 0.07;
/** Shorter than this is not worth holding. */
const MIN_HOLD_SEC = 0.2;
const SAME_LINE_SEC = 0.005;

interface Touch {
  notes: ChartNote[];
  start: number;
}

const endOf = (n: ChartNote) => n.spotTime + (n.type === 'hold' ? n.length : 0);
const isHold = (n: ChartNote) => n.type === 'hold' && n.length > 0;
const touchEnd = (t: Touch) => Math.max(...t.notes.map(endOf));

/**
 * `_nativeLaneCount` is kept for callers: lanes are judged as charted, because
 * the other lane count is laid out (and passed through here) by `laneLayout.ts`.
 */
export function enforceTwoThumbs(notes: readonly ChartNote[], _nativeLaneCount?: LaneCount): ChartNote[] {
  // A sustain cut to a tap by a later line may have been the reason for an
  // earlier bar, so run until nothing changes (holds only ever shrink).
  let result = barAndTrim(notes);
  for (;;) {
    const next = barAndTrim(result);
    if (next.every((n, i) => n.length === result[i].length && n.chordId === result[i].chordId)) return next;
    result = next;
  }
}

function barAndTrim(notes: readonly ChartNote[]): ChartNote[] {
  const result = enforceMobileGroupLimit(notes, 2, SAME_LINE_SEC).sort(
    (a, b) => a.spotTime - b.spotTime || a.lane - b.lane
  );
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

    const stillDown = (n: ChartNote) => isHold(n) && endOf(n) > time - THUMB_RELEASE_SEC + 1e-6;
    /** Runs on past this line, so its thumb cannot come up for it. */
    const runsOn = (t: Touch) => touchEnd(t) > time + 1e-3;

    for (;;) {
      held = held.filter((h) => h.notes.some(stillDown));
      const ribbons = new Set(held.flatMap((h) => h.notes.filter(stillDown).map((n) => n.lane)));
      // Somewhere off the held lanes for the free thumb to land, and no new
      // sustain drawn on top of a running one.
      const reachable =
        line.some((n) => !ribbons.has(n.lane)) && !line.some((n) => isHold(n) && ribbons.has(n.lane));
      const barsOver = held.length === 1 && runsOn(held[0]) && line.length > 1 && reachable;
      const clashes = (n: ChartNote) => stillDown(n) && line.some((m) => m.lane === n.lane);

      let victim = barsOver ? -1 : held.findIndex((h) => h.notes.some(clashes));
      let cut: (n: ChartNote) => boolean = clashes;

      // A held chord (struck together, let go together) and more to play: one
      // thumb takes the whole chord. Two voices of different lengths stay two.
      if (
        held.length === 2 && reachable &&
        Math.abs(held[0].start - held[1].start) <= SAME_LINE_SEC && held.every(runsOn) &&
        Math.abs(touchEnd(held[0]) - touchEnd(held[1])) <= SAME_LINE_SEC
      ) {
        const merged = [...held[0].notes, ...held[1].notes];
        const chordId = `${merged[0].stem}_hold_${merged[0].id}`;
        for (const n of merged) n.chordId = chordId;
        held = [{ notes: merged, start: held[0].start }];
        continue;
      }

      if (victim < 0) {
        // One thumb is busy and stays busy: the other takes the line as one bar.
        if (held.length === 1 && incoming.size > 1 && runsOn(held[0])) {
          const chordId = `${line[0].stem}_hold_${line[0].id}`;
          for (const n of line) n.chordId = chordId;
          incoming.clear();
          incoming.set(chordId, line);
        }
        if (held.length + incoming.size <= 2 || held.length === 0) break;
        // Let go of the sustain that was closest to finishing anyway.
        victim = held.reduce((best, h, k) => (touchEnd(h) < touchEnd(held[best]) ? k : best), 0);
        cut = isHold;
      }

      for (const n of held[victim].notes.filter(cut)) {
        const room = time - THUMB_RELEASE_SEC - n.spotTime;
        if (n.length > room) {
          if (room >= MIN_HOLD_SEC) {
            n.length = Number(room.toFixed(4));
          } else {
            n.type = 'tap';
            n.length = 0;
          }
        }
        // Done with this one for this line, whatever is left of it.
        held[victim] = { ...held[victim], notes: held[victim].notes.filter((m) => m !== n) };
      }
    }

    for (const group of incoming.values()) {
      if (group.some(isHold)) held.push({ notes: group, start: time });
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
