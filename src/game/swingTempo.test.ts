/** Feel (straight or swung) and tempo changes in the Standard chart. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { SR } from './charter/dsp';
import { gridLines, localPeriods, steadyTimes, swingOf } from './charter/feel';

const beatsAt = (bpm: number, count: number, from = 0.5) => Array.from({ length: count }, (_, i) => from + (i * 60) / bpm);
const inBeats = (beats: number[], shares: number[]) =>
  beats.flatMap((b, i) => shares.map((x) => b + x * ((beats[i + 1] ?? 2 * b - beats[i - 1]) - b)));
/** 20 ms frames, as the beat model reports them. */
const frames = (times: number[]) => times.map((t) => Math.round(t * 50) / 50);

test('only a real swing is read as one', () => {
  const beats = beatsAt(100, 64);
  for (const straight of [[0, 0.5], [0, 0.25, 0.5, 0.75], [0, 0.75], [0, 0.5, 0.75], [0.5], [0]]) {
    assert.equal(swingOf(inBeats(beats, straight), beats), 0.5, `straight ${straight}`);
  }
  assert.ok(Math.abs(swingOf(inBeats(beats, [0, 2 / 3]), beats) - 2 / 3) < 0.01, 'shuffle');
  assert.ok(Math.abs(swingOf(inBeats(beats, [0, 1 / 3, 2 / 3]), beats) - 2 / 3) < 0.01, 'triplets');
  assert.ok(Math.abs(swingOf(inBeats(beats, [0, 0.62]), beats) - 0.62) < 0.01, 'light swing');
  // A grid sitting 30 ms early does not change the reading.
  assert.ok(Math.abs(swingOf(inBeats(beats, [0, 2 / 3]).map((t) => t + 0.03), beats) - 2 / 3) < 0.01);
  // A triplet fill now and then does not swing a straight song.
  const mostly = beats.flatMap((b, i) => (i % 8 > 5 ? [0, 1 / 3, 2 / 3] : [0, 0.5]).map((x) => b + x * 0.6));
  assert.equal(swingOf(mostly, beats), 0.5);
});

test('a straight grid is exactly the 16ths; a swung one moves only the off-beats', () => {
  assert.deepEqual(gridLines([1, 2], 1), [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75]);
  const swung = gridLines([0, 1], 1, 2 / 3);
  assert.equal(swung[0], 0);
  assert.equal(swung[4], 1);
  assert.ok(Math.abs(swung[1] - 1 / 3) < 1e-9 && Math.abs(swung[2] - 2 / 3) < 1e-9);
});

test('the tempo of a passage is its own; jitter is not a new tempo', () => {
  const jittery = beatsAt(120, 40).map((t, i) => t + (i % 3) * 0.004);
  assert.ok(localPeriods(jittery, 0.5).every((p) => p === 0.5));
  const beats = [...beatsAt(90, 40), ...beatsAt(150, 40, 0.5 + 40 * (60 / 90))];
  const periods = localPeriods(beats, 0.4);
  assert.ok(Math.abs(periods[10] - 60 / 90) < 1e-6);
  assert.equal(periods[70], 0.4);
  // Speed limits see real spacing in both halves.
  const at = steadyTimes(beats, gridLines(beats, 0.4), 0.4);
  assert.ok(Math.abs(at[41] - at[40] - 60 / 90 / 4) < 1e-6);
  assert.ok(Math.abs(at[281] - at[280] - 0.1) < 1e-6);
});

/** A short pitched blip at each time. */
function plucks(times: number[], duration: number): Float32Array {
  const pcm = new Float32Array(Math.ceil(duration * SR));
  for (const t of times) {
    const at = Math.round(t * SR);
    for (let i = 0; i < 0.1 * SR && at + i < pcm.length; i++) {
      pcm[at + i] += 0.4 * Math.min(1, i / 30) * Math.exp(-i / (0.03 * SR)) * Math.sin((2 * Math.PI * 220 * i) / SR);
    }
  }
  return pcm;
}

test('a shuffle is charted on its swung notes at slow and fast tempos, on 4 and 5 lanes', () => {
  for (const bpm of [80, 120, 150]) {
    const beats = beatsAt(bpm, 64);
    const played = inBeats(beats, [0, 2 / 3]);
    const duration = beats[63] + 1.5;
    for (const laneCount of [4, 5] as const) {
      const out = chartSongFromAudio({
        pcm: { guitar: plucks(played, duration) }, events: {}, bpm, beats: frames(beats),
        downbeats: frames(beats.filter((_, i) => i % 4 === 0)), duration, laneCount,
      });
      assert.equal(out.grid, 'model', `${bpm} BPM`);
      assert.ok(Math.abs(out.swing! - 2 / 3) < 0.04, `${bpm} BPM read as ${out.swing}`);
      const times = out.stems.guitar!.map((n) => n.spotTime);
      const hit = played.filter((t) => times.some((x) => Math.abs(x - t) < 0.035)).length;
      assert.ok(hit > played.length * 0.95, `${bpm} BPM, ${laneCount} lanes: ${hit}/${played.length}`);
    }
  }
});

/** Noise bursts with a low thump under the kicks. */
function kit(hits: Array<{ t: number; kick: boolean }>, duration: number): Float32Array {
  const pcm = new Float32Array(Math.ceil(duration * SR));
  let seed = 7;
  for (const { t, kick } of hits) {
    const at = Math.round(t * SR);
    for (let i = 0; i < 0.08 * SR && at + i < pcm.length; i++) {
      seed = (seed * 16807) % 2147483647;
      pcm[at + i] += 0.25 * Math.exp(-i / (0.012 * SR)) * (seed / 1073741823 - 1);
      pcm[at + i] += 0.4 * Math.exp(-i / (0.03 * SR)) * Math.sin((2 * Math.PI * (kick ? 60 : 220) * i) / SR);
    }
  }
  return pcm;
}

test('drum speed limits follow a tempo change, whichever tempo is the usual one', () => {
  for (const [slow, fast] of [[100, 40], [40, 100]]) {
    const beats = [...beatsAt(90, slow), ...beatsAt(150, fast, 0.5 + slow * (60 / 90))];
    const hits = inBeats(beats, [0, 0.25, 0.5, 0.75]).map((t, i) => ({ t, kick: i % 2 === 0 }));
    const duration = beats[beats.length - 1] + 1;
    const out = chartSongFromAudio({
      pcm: { drums: kit(hits, duration) },
      events: { drums: hits.map((h) => ({ onset: h.t, class: h.kick ? 36 : 38, velocity: 90 })) },
      bpm: 90, beats: frames(beats), downbeats: frames(beats.filter((_, i) => i % 4 === 0)), duration, laneCount: 4,
    });
    const times = [...new Set(out.stems.drums!.map((n) => n.spotTime))];
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] > 0.09, `gap at ${times[i]}`);
    // The 90 BPM passage keeps the same density however much of the song it is.
    const part = times.filter((t) => t >= beats[8] && t < beats[slow - 8]);
    const rate = part.length / (beats[slow - 8] - beats[8]);
    // 16ths at 90 BPM are 6 a second, all of them charted.
    assert.ok(rate > 5.5 && rate < 6.5, `${rate.toFixed(2)} notes a second`);
  }
});
