import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_SONGS } from './demoSongs';
import { createInitialState, getEffectiveLane, handleLanePress } from './engine';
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
