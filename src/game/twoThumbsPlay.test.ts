/**
 * The proof that a chart is playable: a player with exactly two fingers clears
 * it through the real rules engine, on both lane counts, without missing a note
 * or dropping a sustain.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SONGS } from './demoSongs';
import { advancePlayback, createInitialState, handleLanePress, handleLaneRelease } from './engine';
import { screenLane } from './engine/lanes';
import { enforceTwoThumbs, THUMB_RELEASE_SEC } from './twoThumbs';
import { ChartNote, EngineState, HighwaySong, LaneCount, SPATIAL_STEM_ORDER, StemId } from './types';

function playWithTwoThumbs(song: HighwaySong, laneCount: LaneCount, stem: StemId): void {
  let state: EngineState = { ...createInitialState(song, laneCount), phase: 'playing', activeStem: stem };
  const notes = [...state.song.stems[stem]].sort((a, b) => a.spotTime - b.spotTime);
  const fingers: Array<{ lane: number; until: number } | null> = [null, null];

  const lift = (time: number) => {
    fingers.forEach((f, i) => {
      if (!f || f.until > time) return;
      const at = Math.max(state.songTime, f.until);
      state = advancePlayback(state, at).state;
      state = handleLaneRelease(state, f.lane, at).state;
      fingers[i] = null;
    });
  };

  for (let i = 0; i < notes.length; ) {
    const t = notes[i].spotTime;
    const line: ChartNote[] = [];
    while (i < notes.length && notes[i].spotTime - t <= 0.005) line.push(notes[i++]);
    lift(t - THUMB_RELEASE_SEC + 1e-3);
    state = advancePlayback(state, t).state;

    const groups = new Map<string, ChartNote[]>();
    for (const n of line) {
      const key = n.chordId ?? n.id;
      groups.set(key, [...(groups.get(key) ?? []), n]);
    }
    const taps: number[] = [];
    for (const group of groups.values()) {
      if (group.every((n) => state.stems[stem].noteStatus[n.id] !== 'pending')) continue;
      const finger = fingers.findIndex((f) => !f);
      assert.ok(finger >= 0, `a third thumb is needed at ${t.toFixed(2)} on ${laneCount} lanes`);
      const busy = new Set(fingers.flatMap((f) => (f ? [f.lane] : [])));
      // A bar with sustains is pressed on the longest one, as a player would.
      const held = group.filter((n) => n.type === 'hold').sort((a, b) => b.length - a.length);
      const lane = [...held, ...group].map((n) => screenLane(state, n.lane)).find((l) => !busy.has(l));
      assert.ok(lane !== undefined, `no free lane to press at ${t.toFixed(2)} on ${laneCount} lanes`);
      state = handleLanePress(state, lane, t).state;
      const end = Math.max(...group.map((n) => n.spotTime + (n.type === 'hold' ? n.length : 0)));
      fingers[finger] = { lane, until: end };
      if (end <= t) taps.push(finger);
    }
    for (const finger of taps) {
      state = handleLaneRelease(state, fingers[finger]!.lane, t).state;
      fingers[finger] = null;
    }
    for (const n of line) {
      assert.notEqual(state.stems[stem].noteStatus[n.id], 'pending', `${n.id} was not struck at ${t.toFixed(2)}`);
    }
  }
  lift(Number.MAX_SAFE_INTEGER);
  state = advancePlayback(state, state.songTime + 1).state;
  for (const n of notes) assert.equal(state.stems[stem].noteStatus[n.id], 'hit', `${n.id} on ${laneCount} lanes`);
}

const songOf = (guitar: ChartNote[], native: LaneCount): HighwaySong => ({
  ...DEMO_SONGS[0].song,
  nativeLaneCount: native,
  duration: 10_000,
  downbeats: Array.from({ length: 200 }, (_, i) => i * 2),
  stems: { drums: [], bass: [], piano: [], guitar },
});

test('random mixes of 1 to 5 taps and holds are clearable with two thumbs on 4 and 5 lanes', () => {
  let seed = 11;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (const native of [4, 5] as const) {
    for (let run = 0; run < 150; run++) {
      const raw: ChartNote[] = [];
      let t = 1;
      for (let line = 0; line < 40; line++) {
        t += 0.15 * (1 + rand(4));
        const lanes = Array.from({ length: native }, (_, l) => [rand(1000), l]).sort((a, b) => a[0] - b[0]);
        const count = 1 + rand(native);
        const length = 0.3 + rand(12) / 10;
        for (const [, lane] of lanes.slice(0, count)) {
          const held = rand(4) === 0;
          raw.push({
            id: `${line}_${lane}`,
            stem: 'guitar',
            spotTime: Number(t.toFixed(4)),
            lane,
            type: held ? 'hold' : 'tap',
            length: held ? length : 0,
          });
        }
      }
      const song = songOf(enforceTwoThumbs(raw, native), native);
      assert.equal(song.stems.guitar.length, raw.length, 'no note is ever removed');
      playWithTwoThumbs(song, 4, 'guitar');
      playWithTwoThumbs(song, 5, 'guitar');
    }
  }
});

test('the demo songs are clearable with two thumbs', () => {
  for (const { song } of DEMO_SONGS) {
    for (const stem of SPATIAL_STEM_ORDER) {
      if (!song.stems[stem].length) continue;
      playWithTwoThumbs(song, 4, stem);
      playWithTwoThumbs(song, 5, stem);
    }
  }
});
