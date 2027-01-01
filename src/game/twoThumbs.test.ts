import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SONGS } from './demoSongs';
import { createInitialState, handleLanePress, handleLaneRelease } from './engine';
import { enforceTwoThumbs, THUMB_RELEASE_SEC } from './twoThumbs';
import { ChartNote, SPATIAL_STEM_ORDER } from './types';

const note = (id: string, spotTime: number, lane: number, length = 0, chordId?: string): ChartNote => ({
  id,
  stem: 'guitar',
  spotTime,
  lane,
  type: length > 0 ? 'hold' : 'tap',
  length,
  ...(chordId ? { chordId } : {}),
});

/** Most thumbs any beat line needs, counting sustains still being held. */
function peakThumbs(notes: ChartNote[]): number {
  let peak = 0;
  for (const at of notes) {
    const busy = new Set<string>();
    for (const n of notes) {
      const onLine = Math.abs(n.spotTime - at.spotTime) <= 0.005;
      const stillHeld =
        n.type === 'hold' &&
        n.spotTime < at.spotTime - 0.005 &&
        n.spotTime + n.length > at.spotTime - THUMB_RELEASE_SEC + 1e-4;
      if (onLine || stillHeld) busy.add(n.chordId ?? n.id);
    }
    peak = Math.max(peak, busy.size);
  }
  return peak;
}

test('two notes on a line lose their bar, three or more are barred without dropping any', () => {
  const out = enforceTwoThumbs(
    [note('a', 1, 0, 0, 'c'), note('b', 1, 1, 0, 'c'), note('d', 2, 0), note('e', 2, 1), note('f', 2, 3)],
    4
  );
  assert.equal(out.length, 5);
  assert.ok(out.filter((n) => n.spotTime === 1).every((n) => !n.chordId));
  assert.equal(peakThumbs(out), 2);
});

test('notes over a held one are barred for the free thumb, and the sustain is kept', () => {
  const free = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 2)], 4);
  assert.equal(free.find((n) => n.id === 'h')!.length, 2);
  assert.ok(free.every((n) => !n.chordId));

  // The held lane may sit between the two: the bar crosses it.
  const across = enforceTwoThumbs([note('h', 1, 1, 2), note('t', 2, 0), note('u', 2, 3)], 4);
  assert.equal(across.find((n) => n.id === 'h')!.length, 2);
  const [h, t, u] = ['h', 't', 'u'].map((id) => across.find((n) => n.id === id)!);
  assert.ok(!h.chordId && t.chordId && t.chordId === u.chordId);

  const three = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 1), note('u', 2, 2), note('v', 2, 3)], 4);
  assert.equal(new Set(three.filter((n) => n.spotTime === 2).map((n) => n.chordId)).size, 1);
});

test('a sustain still makes way for a note in its own lane, or a third thumb', () => {
  const same = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 0)], 4);
  assert.ok(Math.abs(same.find((n) => n.id === 'h')!.length - (1 - THUMB_RELEASE_SEC)) < 1e-3);

  const both = enforceTwoThumbs([note('h', 1, 0, 2), note('i', 1, 3, 3), note('t', 2, 1)], 4);
  assert.ok(both.find((n) => n.id === 'h')!.length < 1);
  assert.equal(both.find((n) => n.id === 'i')!.length, 3);
});

test('random charts stay within two thumbs, keep every note, and are stable when re-run', () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let run = 0; run < 200; run++) {
    const notes: ChartNote[] = [];
    let t = 0;
    for (let line = 0; line < 40; line++) {
      t += 0.1 * (1 + rand(5));
      const lanes = [0, 1, 2, 3, 4].sort(() => rand(3) - 1).slice(0, 1 + rand(4));
      for (const lane of lanes) notes.push(note(`${line}_${lane}`, t, lane, rand(3) === 0 ? 0.3 + rand(10) / 10 : 0));
    }
    const out = enforceTwoThumbs(notes, 5);
    assert.equal(out.length, notes.length);
    assert.ok(peakThumbs(out) <= 2);
    assert.deepEqual(enforceTwoThumbs(out, 5), out);
  }
});

test('demo highways never ask for a third thumb', () => {
  for (const { song } of DEMO_SONGS) {
    for (const stem of SPATIAL_STEM_ORDER) assert.ok(peakThumbs(song.stems[stem]) <= 2, `${song.id} ${stem}`);
  }
});

test('neighbouring 5-lane notes stay two separate notes in the 4-lane view', () => {
  const base = DEMO_SONGS[0].song;
  const song = {
    ...base,
    nativeLaneCount: 5 as const,
    stems: { ...base.stems, guitar: [note('a', 1, 1), note('b', 1, 2)] },
  };
  const state = createInitialState(song, 4);
  const [a, b] = state.song.stems.guitar;
  assert.notEqual(a.lane, b.lane);
});

/** The lanes of each touch on a line, e.g. "01|23". */
const touches = (notes: ChartNote[], t: number) => {
  const groups = new Map<string, number[]>();
  for (const n of notes.filter((x) => x.spotTime === t).sort((a, b) => a.lane - b.lane)) {
    const key = n.chordId ?? n.id;
    groups.set(key, [...(groups.get(key) ?? []), n.lane]);
  }
  return [...groups.values()].map((lanes) => lanes.join('')).join('|');
};
const find = (notes: ChartNote[], id: string) => notes.find((n) => n.id === id)!;

test('three or more notes are split into the easiest two bars', () => {
  const split = (lanes: number[]) => touches(enforceTwoThumbs(lanes.map((l) => note(`n${l}`, 1, l)), 5), 1);
  assert.equal(split([0, 1, 2]), '01|2', 'the top voice stands alone');
  assert.equal(split([0, 2, 3]), '0|23', 'the wide gap is where it splits');
  assert.equal(split([0, 1, 2, 3]), '01|23', 'shared evenly, not three and one');
  assert.equal(split([0, 1, 2, 3, 4]), '012|34');
});

test('holds in a big chord stay together, so one thumb stays free', () => {
  const out = enforceTwoThumbs([note('a', 1, 0, 1), note('b', 1, 1), note('c', 1, 2, 1), note('d', 1, 3)], 4);
  const holding = new Set(out.filter((n) => n.type === 'hold').map((n) => n.chordId));
  assert.equal(holding.size, 1);
});

test('a chord bar may lie over a running sustain, which keeps its length', () => {
  const out = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 0), note('u', 2, 2)], 4);
  assert.equal(find(out, 'h').length, 2);
  assert.ok(find(out, 't').chordId && find(out, 't').chordId === find(out, 'u').chordId);
});

test('a new sustain is never drawn on top of a running one', () => {
  const out = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 0, 1), note('u', 2, 2)], 4);
  assert.ok(find(out, 'h').length < 1);
  assert.equal(find(out, 't').length, 1);
});

test('a tap barred with a sustain does not block its own lane afterwards', () => {
  const out = enforceTwoThumbs(
    [note('a', 1, 0, 3), note('b', 1, 1), note('c', 1, 2), note('d', 1, 3), note('t', 2, 3)],
    4
  );
  assert.equal(find(out, 'a').length, 3);
});

test('a held chord becomes one barred hold when the other thumb is needed', () => {
  const out = enforceTwoThumbs([note('a', 1, 0, 2), note('b', 1, 2, 2), note('t', 2, 3)], 4);
  assert.equal(find(out, 'a').length, 2);
  assert.equal(find(out, 'b').length, 2);
  assert.ok(find(out, 'a').chordId && find(out, 'a').chordId === find(out, 'b').chordId);
  assert.deepEqual(enforceTwoThumbs(out, 4), out);
});

test('5-lane neighbours are separate lanes: no sustain is cut for the other layout', () => {
  const out = enforceTwoThumbs([note('h', 1, 1, 2), note('t', 2, 2)], 5);
  assert.equal(find(out, 'h').length, 2);
});

test('the thumb on an earlier sustain cannot carry one struck by a bar over it', () => {
  const notes = enforceTwoThumbs([note('h', 1, 0, 3), note('t', 2, 0), note('u', 2, 2, 1.5)], 4);
  const song = { ...DEMO_SONGS[0].song, nativeLaneCount: 4 as const, stems: { drums: [], bass: [], piano: [], guitar: notes } };
  let state = { ...createInitialState(song, 4), phase: 'playing' as const, activeStem: 'guitar' as const };
  const press = (lane: number, t: number) => (state = handleLanePress(state, lane, t).state as typeof state);
  press(0, 1);
  press(2, 2);
  state = handleLaneRelease(state, 2, 2.2).state as typeof state;
  assert.equal(state.stems.guitar.noteStatus.u, 'missed');
  assert.equal(state.stems.guitar.noteStatus.h, 'holding');
});
