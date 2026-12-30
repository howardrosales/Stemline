import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinDrumStrikes, DRUM_LIMITS } from './charter/drumPlayability';
import { applyTranscription } from './charter/drumTranscription';
import type { DrumHit, DrumKind } from './charter/drums';
import { buildChartFromAnalysis } from './charting';

/** A 16th grid at 120 bpm; `heard` lines have an audio attack read as `kinds`. */
function lines(count: number, heard: Record<number, DrumKind[]> = {}): DrumHit[] {
  return Array.from({ length: count }, (_, i) => ({
    i, t: i * 0.125, on: i in heard, level: 0.5, kinds: new Set(heard[i] ?? []), attack: i in heard,
    said: new Set<DrumKind>(), ghosts: new Set<DrumKind>(), strength: 0, trusted: false,
  }));
}
const kindsAt = (hits: DrumHit[], i: number) => [...hits[i].kinds].sort();
const loud = () => true;

test('the transcription charts hits the audio detector missed, one line per event', () => {
  const hits = lines(16, { 0: ['kick'] });
  const events = [0, 1, 2, 3].map((i) => ({ onset: i * 0.125 + 0.02, class: 36, velocity: 100 }));
  applyTranscription(hits, events, 0, 0.5, loud);
  assert.deepEqual(hits.filter((h) => h.on).map((h) => h.i), [0, 1, 2, 3]);
});

test('ghost notes and hand percussion get no note', () => {
  const hits = lines(16, { 0: ['snare'], 3: ['snare'], 6: ['hat'] });
  applyTranscription(hits, [
    { onset: 0, class: 38, velocity: 100 },
    { onset: 0.375, class: 38, velocity: 25 },
    { onset: 0.75, class: 54, velocity: 100 },
  ], 0, 0.5, loud);
  assert.deepEqual(hits.filter((h) => h.on).map((h) => h.i), [0]);
});

test('a bar the model missed keeps the audio reading, and silence stays empty', () => {
  const hits = lines(32, { 0: ['kick'], 16: ['kick'], 20: ['snare'] });
  applyTranscription(hits, [{ onset: 0, class: 36 }, { onset: 1, class: 38 }], 0, 0.5, (t) => t < 0.5);
  assert.deepEqual(kindsAt(hits, 16), ['kick']);
  assert.deepEqual(kindsAt(hits, 20), ['snare']);
  assert.equal(hits[8].on, false);
});

test('a chart inside the limits is left alone', () => {
  const strikes = Array.from({ length: 32 }, (_, i) => ({ t: i * 0.25, lanes: [i % 2], weight: 1 }));
  assert.deepEqual(thinDrumStrikes(strikes, 5), strikes);
});

test('fast passages are thinned to two-thumb speed, keeping the strong strikes', () => {
  // 16th double kick at 170 bpm, accented on every beat.
  const strikes = Array.from({ length: 128 }, (_, i) => ({ t: (i * 60) / 170 / 4, lanes: [0], weight: i % 4 === 0 ? 3 : 0 }));
  const kept = thinDrumStrikes(strikes, 5);
  for (let i = 1; i < kept.length; i++) assert.ok(kept[i].t - kept[i - 1].t >= DRUM_LIMITS.sameThumbGap);
  for (const s of kept) {
    assert.ok(kept.filter((k) => k.t >= s.t && k.t < s.t + 1).length <= DRUM_LIMITS.burst);
    assert.ok(kept.filter((k) => k.t >= s.t && k.t < s.t + 4).length <= DRUM_LIMITS.sustained * 4);
  }
  assert.ok(strikes.filter((s) => s.weight === 3).every((s) => kept.includes(s)));
});

test('the no-audio chart gives hand percussion no lane', () => {
  const events = Array.from({ length: 8 }, (_, i) => ({ onset: i * 0.5, class: i % 2 ? 54 : 36, velocity: 100 }));
  const song = buildChartFromAnalysis({
    version: 2, duration: 6, bpm: 120, beats: events.map((e) => e.onset), downbeats: [0, 2], sections: [],
    events: { drums: events, bass: [], guitar: [], piano: [], other: [] },
  });
  assert.ok(song.stems.drums.length > 0);
  assert.ok(song.stems.drums.every((n) => n.lane === 0));
});
