import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SONGS } from './demoSongs';
import { createInitialState, handleLanePress } from './engine';
import { enforceTwoThumbs, THUMB_RELEASE_SEC } from './twoThumbs';
import { ChartNote, SPATIAL_STEM_ORDER } from './types';

const note = (id: string, spotTime: number, lane: number, length = 0): ChartNote => ({
  id,
  stem: 'guitar',
  spotTime,
  lane,
  type: length > 0 ? 'hold' : 'tap',
  length,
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
      if (onLine || stillHeld) busy.add(n.id);
    }
    peak = Math.max(peak, busy.size);
  }
  return peak;
}

const find = (notes: ChartNote[], id: string) => notes.find((n) => n.id === id);
const ids = (notes: ChartNote[]) => notes.map((n) => n.id).sort().join(' ');
const line = (lanes: number[]) => lanes.map((l) => note(`n${l}`, 1, l));

test('two notes on a line stay, three or more are cut to the widest pair', () => {
  const lanes = (l: number[]) => enforceTwoThumbs(line(l), 5).map((n) => n.lane).join('');
  assert.equal(lanes([1, 2]), '12');
  assert.equal(lanes([0, 1, 2]), '02');
  assert.equal(lanes([0, 1, 2, 3, 4]), '04');
});

test('a sustain in a big line is kept ahead of a wider tap', () => {
  const out = enforceTwoThumbs([note('a', 1, 0), note('b', 1, 1, 1), note('c', 1, 2, 1), note('d', 1, 4)], 5);
  assert.equal(ids(out), 'b c');
});

test('over a held note the free thumb gets one note, and the sustain is kept', () => {
  const out = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 1), note('u', 2, 3)], 4);
  assert.equal(find(out, 'h')!.length, 2);
  assert.equal(ids(out), 'h u', 'the one farther from the held lane');
});

test('a note on the held lane gives way to one beside it', () => {
  const out = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 0), note('u', 2, 2)], 4);
  assert.equal(find(out, 'h')!.length, 2);
  assert.equal(ids(out), 'h u');
});

test('a sustain still makes way for a note in its own lane, or a third thumb', () => {
  const same = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 0)], 4);
  assert.ok(Math.abs(find(same, 'h')!.length - (1 - THUMB_RELEASE_SEC)) < 1e-3);

  const both = enforceTwoThumbs([note('h', 1, 0, 2), note('i', 1, 3, 3), note('t', 2, 1)], 4);
  assert.ok(find(both, 'h')!.length < 1);
  assert.equal(find(both, 'i')!.length, 3);
  assert.equal(find(both, 't')!.lane, 1);
});

test('a sustain ending on a line lets both thumbs take it', () => {
  const out = enforceTwoThumbs([note('h', 1, 0, 1), note('t', 2, 1), note('u', 2, 3)], 4);
  assert.equal(ids(out), 'h t u');
  assert.ok(find(out, 'h')!.length <= 1 - THUMB_RELEASE_SEC + 1e-3);
});

test('random charts stay within two thumbs, add or move nothing, and are stable when re-run', () => {
  let seed = 7;
  const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let run = 0; run < 200; run++) {
    const notes: ChartNote[] = [];
    let t = 0;
    for (let i = 0; i < 40; i++) {
      t += 0.1 * (1 + rand(5));
      const lanes = [0, 1, 2, 3, 4].sort(() => rand(3) - 1).slice(0, 1 + rand(4));
      for (const lane of lanes) notes.push(note(`${i}_${lane}`, t, lane, rand(3) === 0 ? 0.3 + rand(10) / 10 : 0));
    }
    const out = enforceTwoThumbs(notes, 5);
    const original = new Map(notes.map((n) => [n.id, n]));
    for (const n of out) {
      const was = original.get(n.id)!;
      assert.deepEqual([n.spotTime, n.lane], [was.spotTime, was.lane]);
      assert.ok(n.length <= was.length);
    }
    // Every beat line keeps something to play.
    assert.equal(new Set(out.map((n) => n.spotTime)).size, new Set(notes.map((n) => n.spotTime)).size);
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

test('each note of a pair needs its own press', () => {
  const song = { ...DEMO_SONGS[0].song, nativeLaneCount: 4 as const, stems: { drums: [], bass: [], piano: [], guitar: [note('a', 1, 0), note('b', 1, 2)] } };
  const state = { ...createInitialState(song, 4), phase: 'playing' as const, activeStem: 'guitar' as const };
  const pressed = handleLanePress(state, 0, 1).state;
  assert.equal(pressed.stems.guitar.noteStatus.a, 'hit');
  assert.equal(pressed.stems.guitar.noteStatus.b, 'pending');
});
