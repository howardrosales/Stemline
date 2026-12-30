import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BASS_LIMITS, applyBassDynamics, bassDynamics, bassLanes, cleanBassEvents, dropBassOvertones, limitBassSpeed,
} from './bass';
import { arrangements } from '../tiers';
import type { ChartNote, HighwaySong } from '../types';
import type { Slot } from './pitched';

/** Bars of 16th slots at `bpm`; `roots(bar, k)` gives the pitch there, or null. */
function slots(bpm: number, bars: number, roots: (bar: number, k: number) => number | null): Slot[] {
  return Array.from({ length: bars * 16 }, (_, i) => {
    const root = roots(Math.floor(i / 16), i % 16);
    return {
      i, t: 1 + (i * 15) / bpm, strength: 1, level: 1, on: root !== null,
      chord: false, root: root ?? -1, heard: true, backed: true,
    };
  });
}

function assertPlayable(list: Slot[]) {
  const t = list.filter((s) => s.on).map((s) => s.t);
  t.forEach((start, i) => {
    if (i) assert.ok(start - t[i - 1] >= BASS_LIMITS.minGap);
    assert.ok(t.filter((x) => x >= start && x < start + 1 - 1e-4).length <= BASS_LIMITS.burst);
    assert.ok(t.filter((x) => x >= start && x < start + 4 - 1e-4).length <= BASS_LIMITS.sustained * 4);
  });
}

test('one bass note at a time: the loudest wins, the fundamental on a tie', () => {
  const out = cleanBassEvents([
    { onset: 1.0, pitch: 40, velocity: 40 },
    { onset: 1.01, pitch: 28, velocity: 90 },
    { onset: 2.0, pitch: 45 },
    { onset: 2.02, pitch: 33 },
    { onset: 2.3, pitch: 35 },
  ]);
  assert.deepEqual(out.map((e) => e.pitch), [28, 33, 35]);
});

test('a fast 16th stream is thinned to two-thumb limits, the same in every bar', () => {
  for (const bpm of [100, 120, 135, 160]) {
    const list = slots(bpm, 12, (_, k) => (k % 8 < 4 ? 28 : 35));
    limitBassSpeed(list, 0);
    assertPlayable(list);
    const bar = (b: number) => list.slice(b * 16, b * 16 + 16).map((s) => Number(s.on)).join('');
    for (let b = 2; b < 11; b++) assert.equal(bar(b), bar(1), `${bpm} BPM, bar ${b}`);
    for (let k = 0; k < 16; k += 4) assert.ok(list[16 + k].on, 'every beat stays');
  }
});

test('a line that is already comfortable is left alone', () => {
  const list = slots(170, 8, (_, k) => (k % 2 ? null : 28));
  limitBassSpeed(list, 0);
  assert.equal(list.filter((s) => s.on).length, 64);
});

test('same notes share a lane, higher is further right, repeats are identical', () => {
  const riff = [28, 40, 31, 33];
  const hits = slots(110, 8, (b, k) => (k % 4 ? null : riff[k / 4] + (b % 4 === 3 ? 5 : 0))).filter((s) => s.on);
  for (const lanes of [4, 5]) {
    const out = bassLanes(hits, lanes, 0, () => 1).map((l) => l[0]);
    assert.ok(out.every((l) => l >= 0 && l < lanes));
    for (let b = 0; b < 8; b++) {
      const [low, octave, mid, high] = out.slice(b * 4, b * 4 + 4);
      assert.ok(low < mid && mid < high && high < octave);
    }
    assert.deepEqual(out.slice(16, 28), out.slice(0, 12));
  }
});

test('a bar with more notes than lanes is split, and stays on the highway', () => {
  const hits = slots(100, 2, (_, k) => (k % 2 ? null : 28 + k / 2));
  for (const lanes of [4, 5]) {
    const out = bassLanes(hits.filter((s) => s.on), lanes, 0, () => 1);
    assert.equal(out.length, 16);
    out.forEach(([l]) => assert.ok(Number.isInteger(l) && l >= 0 && l < lanes));
  }
});

const pluck = (onset: number, velocity: number, pitch = 40) => ({ onset, offset: onset + 0.1, pitch, velocity });

test('ghost notes are quiet on both sides; a quiet section is not made of ghosts', () => {
  const groove = Array.from({ length: 32 }, (_, i) => pluck(i * 0.25, i % 4 === 3 ? 30 : 100));
  const marks = bassDynamics(groove);
  assert.deepEqual(groove.map((e) => marks.get(e) === 'ghost'), groove.map((e) => e.velocity === 30));
  const drop = Array.from({ length: 32 }, (_, i) => pluck(i * 0.5, i < 16 ? 110 : 40));
  assert.equal(bassDynamics(drop).size, 0);
  // No loudness information: nothing is judged.
  assert.equal(bassDynamics(groove.map((e) => ({ ...e, velocity: 80 }))).size, 0);
});

test('a ghost note is left off an off-16th only, and cannot be voted back', () => {
  const list = slots(100, 2, () => 40);
  const events = list.map((s) => pluck(s.t, s.i % 16 === 3 || s.i % 16 === 6 ? 25 : 100));
  applyBassDynamics(list, events);
  assert.equal(list[3].on || list[3].heard || Boolean(list[3].backed), false);
  assert.equal(list[6].on, true);
  assert.equal(list[2].on, true);
});

test('thinning keeps an accented 16th, and still keeps every beat', () => {
  const thinned = (accent: boolean) => {
    const list = slots(100, 8, (_, k) => 28 + k);
    for (const s of list) s.accent = accent && s.i % 16 === 15;
    limitBassSpeed(list, 0);
    assertPlayable(list);
    for (let k = 16; k < 32; k += 4) assert.ok(list[k].on);
    return list[31].on;
  };
  assert.equal(thinned(false), false);
  assert.equal(thinned(true), true);
});

test('one pitch too many shares a lane instead of moving the root', () => {
  // E D E' G A: five notes on four lanes, D and E a whole step apart.
  const riff = [28, 26, 40, 31, 33, 28, 40, 28];
  const hits = slots(100, 4, (_, k) => (k % 2 ? null : riff[k / 2])).filter((s) => s.on);
  const out = bassLanes(hits, 4, 0, () => 1).map((l) => l[0]);
  const lanesOf = (p: number) => new Set(out.filter((_, i) => hits[i].root === p));
  riff.forEach((p) => assert.equal(lanesOf(p).size, 1, `pitch ${p}`));
  assert.deepEqual([...lanesOf(26)], [...lanesOf(28)]);
  for (const [low, high] of [[28, 31], [31, 33], [33, 40]]) assert.ok([...lanesOf(low)][0] < [...lanesOf(high)][0]);
});

test('an overtone over a ringing note is not a second note', () => {
  const out = dropBassOvertones([
    { onset: 1, offset: 2, pitch: 28 },
    { onset: 1.5, offset: 1.9, pitch: 40 },
    { onset: 2.5, offset: 2.7, pitch: 40 },
  ]);
  assert.deepEqual(out.map((e) => e.onset), [1, 2.5]);
});

test('harder bass tiers keep each pitch on its Standard lane', () => {
  const pitches = [28, 28, 31, 31, 33, 33, 35, 35];
  const played = Array.from({ length: 128 }, (_, i) => pluck(1 + i * 0.3, 90, pitches[i % 8]));
  const lane: Record<number, number> = { 28: 0, 31: 1, 33: 3, 35: 4 };
  const none: ChartNote[] = [];
  const bass = played.flatMap((e, i): ChartNote[] =>
    i % 2 ? [] : [{ id: `b${i}`, stem: 'bass', spotTime: e.onset, lane: lane[e.pitch], type: 'tap', length: 0 }]
  );
  const beats = Array.from({ length: 70 }, (_, i) => 1 + i * 0.6);
  const song = {
    bpm: 100, duration: 42, beats, downbeats: beats.filter((_, i) => i % 4 === 0), sections: [],
    stems: { drums: none, bass, guitar: none, piano: none, other: none }, nativeLaneCount: 5,
  } as unknown as HighwaySong;
  const harder = arrangements(song, () => ({ bass: played })).songs[2]!.stems.bass;
  assert.ok(harder.length > bass.length);
  const onsets = new Map<number, number>();
  for (const n of harder) onsets.set(n.spotTime, (onsets.get(n.spotTime) ?? 0) + 1);
  // Two-thumb accents are meant to add a second lane; single notes are not.
  for (const n of harder.filter((x) => onsets.get(x.spotTime) === 1)) {
    const e = played.find((x) => Math.abs(x.onset - n.spotTime) < 0.05)!;
    assert.equal(n.lane, lane[e.pitch], `pitch ${e.pitch} at ${n.spotTime}`);
  }
});
