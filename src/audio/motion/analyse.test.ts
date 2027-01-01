import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SynthEvent } from '../../model/bundle';
import { MOTION_LEVEL_HZ } from '../../model/stemMotion';
import { ANALYSIS_HZ, meanSquares, trackFromEnvelope, trackFromEvents } from './analyse';

const RATE = 8000;

/** Loudness windows of a signal, the way motionSource reads a decoded stem. */
function envelope(seconds: number, sample: (t: number) => number): Float32Array {
  const data = Float32Array.from({ length: seconds * RATE }, (_, i) => sample(i / RATE));
  const out = new Float32Array(seconds * ANALYSIS_HZ);
  meanSquares([data], RATE, out, 0, out.length);
  return out.map(Math.sqrt);
}

/** A click every half second, starting at 0.5 s. */
const clicks = (t: number) =>
  t >= 0.5 && t % 0.5 < 0.05 ? 0.6 * Math.sin(t * 2 * Math.PI * 900) : 0;

test('finds each drum hit once, close to where it sounds', () => {
  const track = trackFromEnvelope(envelope(4, clicks), 'drums');
  assert.equal(track.times.length, 7);
  track.times.forEach((t, i) => assert.ok(Math.abs(t - (0.5 + i * 0.5)) < 0.02, `hit ${i} at ${t}`));
  assert.ok(track.power.every((p) => p > 0.6 && p <= 1));
});

test('a held low bass note is one hit, not one per wave', () => {
  const track = trackFromEnvelope(
    envelope(4, (t) => (t >= 1 && t < 3 ? 0.5 * Math.sin(t * 2 * Math.PI * 41) : 0)),
    'bass'
  );
  assert.equal(track.times.length, 1);
  assert.ok(Math.abs(track.times[0] - 1) < 0.05);
});

test('bass swells and fades slower than drums', () => {
  const burst = envelope(3, (t) => (t >= 1 && t < 1.5 ? 0.5 * Math.sin(t * 2 * Math.PI * 200) : 0));
  const level = (stem: 'bass' | 'drums', t: number) =>
    trackFromEnvelope(burst, stem).level[Math.round(t * MOTION_LEVEL_HZ)];
  assert.ok(level('drums', 1.04) > level('bass', 1.04));
  assert.ok(level('bass', 1.8) > level('drums', 1.8));
});

test('a silent or empty stem moves nothing', () => {
  for (const track of [
    trackFromEnvelope(envelope(2, () => 0.001), 'piano'),
    trackFromEnvelope(new Float32Array(0), 'piano'),
    trackFromEvents([], 'piano'),
  ]) {
    assert.equal(track.times.length, 0);
    assert.equal(track.level.length, 0);
  }
});

test('a quiet stem is scaled to its own loudness', () => {
  const track = trackFromEnvelope(envelope(4, (t) => clicks(t) * 0.05), 'drums');
  assert.equal(track.times.length, 7);
});

test('demo songs: chords are one hit and hats stay small', () => {
  const events: SynthEvent[] = [
    { stem: 'drums', time: 0, duration: 0.14, drumKind: 'kick', gain: 0.9 },
    { stem: 'drums', time: 0.5, duration: 0.05, drumKind: 'hat', gain: 0.35 },
    { stem: 'guitar', time: 1, duration: 0.5, freq: 220, gain: 0.5 },
    { stem: 'guitar', time: 1, duration: 0.5, freq: 330, gain: 0.5 },
  ];
  const drums = trackFromEvents(events, 'drums');
  assert.equal(drums.times.length, 2);
  assert.ok(drums.power[0] > 0.9 && drums.power[1] < 0.35);
  assert.equal(trackFromEvents(events, 'guitar').times.length, 1);
});
