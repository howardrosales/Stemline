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

test('a sustain is shortened only when it would need a third thumb', () => {
  const free = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 2)], 4);
  assert.equal(free.find((n) => n.id === 'h')!.length, 2);

  const crowded = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 2, 2), note('u', 2, 3)], 4);
  assert.ok(Math.abs(crowded.find((n) => n.id === 'h')!.length - (1 - THUMB_RELEASE_SEC)) < 1e-3);

  const tooShort = enforceTwoThumbs([note('h', 1, 0, 2), note('t', 1.2, 2), note('u', 1.2, 3)], 4);
  assert.equal(tooShort.find((n) => n.id === 'h')!.type, 'tap');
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

test('notes merged into one lane by the 4-lane view are hit by one tap', () => {
  const base = DEMO_SONGS[0].song;
  const song = {
    ...base,
    nativeLaneCount: 5 as const,
    stems: { ...base.stems, guitar: [note('a', 1, 1), note('b', 1, 2)] },
  };
  const state = { ...createInitialState(song, 4), phase: 'playing' as const, activeStem: 'guitar' as const };
  const { state: after } = handleLanePress(state, getEffectiveLane(1, 4, 5), 1);
  assert.equal(after.stems.guitar.noteStatus.a, 'hit');
  assert.equal(after.stems.guitar.noteStatus.b, 'hit');
});
