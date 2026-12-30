import { test } from 'node:test';
import assert from 'node:assert/strict';
import { thinDrumStrikes, easeRolls, drumThumbs, DRUM_LIMITS } from './charter/drumPlayability';
import { applyTranscription } from './charter/drumTranscription';
import type { DrumHit, DrumKind } from './charter/drums';
import { drumBarStarts } from './charter/drumBars';
import { relaneNotes } from './laneLayout';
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
  assert.deepEqual(thinDrumStrikes(strikes), strikes);
});

test('fast passages are thinned to two-thumb speed, keeping the strong strikes', () => {
  // 16th double kick at 170 bpm, accented on every beat.
  const strikes = Array.from({ length: 128 }, (_, i) => ({ t: (i * 60) / 170 / 4, lanes: [0], weight: i % 4 === 0 ? 3 : 0 }));
  const kept = thinDrumStrikes(strikes);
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

const SIXTEENTHS = Array.from({ length: 160 }, (_, i) => i * 0.125);

test('a soft verse keeps its backbeat next to a loud chorus, and ghosts still go', () => {
  // Four bars at 38% of the chorus velocity, then four loud bars with one ghost.
  const events = Array.from({ length: 32 }, (_, beat) => ({
    onset: beat * 0.5, class: 38, velocity: beat < 16 ? 38 : 100,
  }));
  events.push({ onset: 12.125, class: 38, velocity: 25 });
  events.sort((a, b) => a.onset - b.onset);
  const hits = lines(128);
  applyTranscription(hits, events, 0, 0.5, loud);
  assert.ok(Array.from({ length: 32 }, (_, beat) => hits[beat * 4].kinds.has('snare')).every(Boolean));
  assert.equal(hits[97].on, false);
});

test('drum bars follow the model downbeats, even where the grid phase disagrees', () => {
  const downbeats = [0.25, 2.25, 4.25, 6.25, 8.25];
  const starts = drumBarStarts(SIXTEENTHS, downbeats, 0.5, 0);
  assert.deepEqual(starts.filter((s) => s >= 0 && s <= 66), [2, 18, 34, 50, 66]);
  // A skipped downbeat is filled in, and no downbeats falls back to the phase.
  assert.ok(drumBarStarts(SIXTEENTHS, [0, 2, 4, 8, 10], 0.5, 0).includes(48));
  assert.ok(drumBarStarts(SIXTEENTHS, [], 0.5, 1).includes(4));
});

test('the middle pad of five belongs to the right thumb, as on four lanes', () => {
  // Snare (left), then a hat in the middle lane one 16th later at 125 bpm.
  const strikes = [{ t: 0, lanes: [1], weight: 2 }, { t: 0.12, lanes: [2], weight: 1 }];
  assert.equal(thinDrumStrikes(strikes).length, 2);
  // The same pad twice is still one thumb.
  assert.equal(thinDrumStrikes([{ ...strikes[1], t: 0 }, strikes[1]]).length, 1);
});

test('tom and crash together stay off the hi-hat pad on four lanes', () => {
  const notes = [3, 4].map((lane) => ({
    id: `d${lane}`, stem: 'drums' as const, spotTime: 1, lane, type: 'tap' as const, length: 0,
  }));
  assert.deepEqual(relaneNotes(notes, 5, 4, 'drums', [0]).map((n) => n.lane), [3, 3]);
});

test('the right thumb is never asked for hi-hat then tom faster than it can move', () => {
  const strikes = [{ t: 0, lanes: [1], weight: 3 }, { t: 0.12, lanes: [2], weight: 1 }, { t: 0.24, lanes: [3], weight: 2 }];
  assert.deepEqual(thinDrumStrikes(strikes).map((s) => s.lanes[0]), [1, 3]);
});

test('one thumb gets no long run and no more than its share of a second', () => {
  // 150 ms apart: allowed one by one, far too much for one thumb as a stream.
  const kept = thinDrumStrikes(Array.from({ length: 64 }, (_, i) => ({ t: i * 0.15, lanes: [i % 2], weight: i % 2 })));
  let run = 1;
  for (let i = 1; i < kept.length; i++) {
    run = kept[i].t - kept[i - 1].t < DRUM_LIMITS.fastSec ? run + 1 : 1;
    assert.ok(run <= DRUM_LIMITS.thumbRun, `run of ${run}`);
  }
  for (const s of kept) {
    const second = kept.filter((k) => k.t >= s.t && k.t < s.t + 1 && drumThumbs(k.lanes) & 1);
    assert.ok(second.length <= DRUM_LIMITS.thumbBurst);
  }
});

test('a long roll on one pad becomes steady 8ths, a short burst is left alone', () => {
  const roll = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ t: i * 0.15, lanes: [1], weight: 1, sixteenth: i % 2 === 1 }));
  assert.deepEqual(easeRolls(roll(16)), roll(16).filter((s) => !s.sixteenth));
  assert.equal(easeRolls(roll(5)).length, 5);
});
