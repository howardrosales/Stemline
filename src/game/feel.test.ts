import assert from 'node:assert/strict';
import test from 'node:test';
import { OutputLatencyTracker, heardSongTime, reportedLatencySec } from '../audio/outputLatency';
import { eventKind } from './charter/drums';
import { SR } from './charter/dsp';
import { MAX_SHIFT_SEC, alignBeats, placeOnAttacks } from './charter/timing';
import { normalizeDrumClasses } from './drumClasses';
import { createInitialState, handleLanePress } from './engine';
import type { ChartNote, HighwaySong } from './types';

const drumAnalysis = (modelsRun: string[]) => ({
  modelsRun,
  events: { drums: [36, 38, 42, 46, 48, 50, 54].map((c) => ({ class: c, onset: 0 })) },
});

test('drum model classes become General MIDI exactly once', () => {
  const once = normalizeDrumClasses(drumAnalysis(['adt-str-tau-0.8']));
  assert.deepEqual(once.events.drums.map((e) => e.class), [36, 38, 42, 49, 51, 54, 63]);
  assert.equal(normalizeDrumClasses(once), once);
  const plain = drumAnalysis(['something-else']);
  assert.equal(normalizeDrumClasses(plain), plain);
});

test('tambourine has no lane, ride keeps time, crash stays a crash', () => {
  assert.equal(eventKind(54), null);
  assert.equal(eventKind(51), 'hat');
  assert.equal(eventKind(49), 'crash');
  assert.equal(eventKind(50), 'tom');
});

/** Short decaying noise bursts at the given times. */
function clicks(times: number[], seconds: number): Float32Array {
  const pcm = new Float32Array(Math.round(seconds * SR));
  let seed = 7;
  for (const t of times) {
    const start = Math.round(t * SR);
    for (let i = 0; i < 2000; i++) {
      seed = (seed * 16807) % 2147483647;
      pcm[start + i] = (seed / 2147483647 - 0.5) * Math.exp(-i / 500);
    }
  }
  return pcm;
}

const grid = { beats: [1, 1.5, 2, 2.5], lines: [], period: 0.5 };
const strike = (t: number, len = 0) => ({ t, lanes: [0], len, chord: false });

test('strikes move from their grid line onto the attack, keeping sustain ends', () => {
  const attacks = [1.028, 1.47, 2.0];
  const out = placeOnAttacks([strike(1), strike(1.5), strike(2, 0.4)], clicks(attacks, 4), [], grid);
  out.forEach((s, i) => assert.ok(Math.abs(s.t - attacks[i]) < 0.006, `${s.t} vs ${attacks[i]}`));
  assert.ok(Math.abs(out[2].t + out[2].len - 2.4) < 1e-6);
});

test('with nothing to hear or far away, a strike stays near its line', () => {
  const [silent] = placeOnAttacks([strike(1)], new Float32Array(SR * 2), [], grid);
  assert.equal(silent.t, 1);
  const [far] = placeOnAttacks([strike(1)], clicks([1.2], 2), [], grid);
  assert.ok(Math.abs(far.t - 1) <= MAX_SHIFT_SEC);
});

test('soft parts follow the transcription', () => {
  const [s] = placeOnAttacks([strike(1)], clicks([1.035], 2), [{ onset: 0.98 }], grid, true);
  assert.ok(Math.abs(s.t - 0.98) < 1e-6);
});

test('beat lines follow their notes and stay in order', () => {
  const beats = alignBeats([1, 1.5, 2], [{ from: [strike(1), strike(2)], to: [strike(1.02), strike(2.04)] }]);
  assert.ok(Math.abs(beats[0] - 1.02) < 1e-9);
  assert.ok(Math.abs(beats[2] - 2.025) < 1e-9, 'beat shift is capped');
  assert.ok(beats[1] > beats[0] && beats[1] < beats[2]);
});

function playing(times: number[]) {
  const drums: ChartNote[] = times.map((spotTime, i) => ({
    id: `n${i}`, stem: 'drums', spotTime, lane: 0, type: 'tap', length: 0,
  }));
  const song: HighwaySong = {
    id: 's', title: 's', bpm: 120, duration: 20, nativeLaneCount: 4, beats: [], downbeats: [], sections: [],
    stems: { drums, bass: [], guitar: [], piano: [], other: [] },
  };
  return { ...createInitialState(song, 4), phase: 'playing' as const };
}

const struck = (state: ReturnType<typeof playing>, at: number) =>
  handleLanePress(state, 0, at).events[0].noteTime;

test('a late run of fast notes is taken in order instead of skipping ahead', () => {
  assert.equal(struck(playing([1, 1.15]), 1.09), 1);
});

test('dead on the newer note with the older one well gone takes the newer', () => {
  assert.equal(struck(playing([1, 1.1]), 1.09), 1.1);
});

test('heard time waits for the speaker but follows a real rewind', () => {
  assert.equal(heardSongTime(10, 10.05, 0), 10.05);
  assert.equal(heardSongTime(10, 10.05, 0.2), 10);
  assert.ok(Math.abs(heardSongTime(10, 10.5, 0.2) - 10.3) < 1e-9);
  assert.equal(heardSongTime(10, 2, 0.2), 2);
});

test('latency reports are capped, smoothed and held steady', () => {
  assert.equal(reportedLatencySec({ outputLatency: 9 }), 0.3);
  assert.equal(reportedLatencySec({ baseLatency: 0.01 }), 0.01);
  assert.equal(reportedLatencySec({}), 0);
  const tracker = new OutputLatencyTracker();
  assert.equal(tracker.read({ outputLatency: 0.1 }, 0), 0.1);
  assert.equal(tracker.read({ outputLatency: 0.105 }, 200), 0.1);
});
