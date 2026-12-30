/** Hand-charting rules for the "other" part (synths, strings, pads, leads). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAnalysisJson } from '../audio/zip/analysis';
import { chartSongFromAudio, SongChartInput } from './charter';
import type { SourceEvent } from './charter/common';
import { alignOtherEvents, cleanOtherEvents } from './charter/other';
import { SR } from './charter/dsp';
import { PROFILES, Slot, finishPitched } from './charter/pitched';
import { arrangements } from './tiers';
import type { ChartNote, HighwaySong, LaneCount } from './types';

interface Tone {
  t: number;
  len: number;
  pitch: number;
  amp?: number;
}

function render(tones: Tone[], duration: number): Float32Array {
  const pcm = new Float32Array(Math.ceil(duration * SR));
  for (const { t, len, pitch, amp = 0.3 } of tones) {
    const hz = 440 * 2 ** ((pitch - 69) / 12);
    const start = Math.round(t * SR);
    const n = Math.round(len * SR);
    for (let i = 0; i < n && start + i < pcm.length; i++) {
      const edge = Math.min(1, i / (0.008 * SR), (n - i) / (0.04 * SR));
      const x = (2 * Math.PI * hz * i) / SR;
      pcm[start + i] += amp * edge * (Math.sin(x) + 0.4 * Math.sin(2 * x) + 0.2 * Math.sin(3 * x));
    }
  }
  return pcm;
}

const written = (tones: Tone[]): SourceEvent[] =>
  tones.map(({ t, len, pitch }) => ({ onset: t, offset: t + len, pitch, velocity: 80 }));

interface Options {
  bpm?: number;
  lanes?: LaneCount;
  events?: SourceEvent[];
  extra?: Partial<SongChartInput> & { transcribed?: string[] };
}

function chart(tones: Tone[], { bpm = 120, lanes = 5, events = written(tones), extra = {} }: Options = {}): ChartNote[] {
  const beat = 60 / bpm;
  const duration = Math.max(...tones.map((t) => t.t + t.len)) + 2;
  const beats = Array.from({ length: Math.floor(duration / beat) }, (_, i) => i * beat);
  return chartSongFromAudio({
    pcm: { other: render(tones, duration) },
    events: { other: events },
    bpm,
    beats,
    downbeats: beats.filter((_, i) => i % 4 === 0),
    duration,
    laneCount: lanes,
    ...extra,
  }).stems.other!;
}

const near = (notes: ChartNote[], t: number) => notes.filter((n) => Math.abs(n.spotTime - t) < 0.05);

/** A line of quarter notes in bars of four: `bars[b][k]` is the pitch on beat k. */
const quarters = (bars: number[][], beat = 0.5): Tone[] =>
  bars.flatMap((bar, b) => bar.map((pitch, k) => ({ t: (b * 4 + k) * beat, len: beat * 0.6, pitch })));

const RIFF = [64, 67, 71, 67];

test('a 16th pickup never costs the downbeat that follows it', () => {
  // Lines 31 (pickup) and 32 (bar line) both heard: only one fits at this speed.
  const slots: Slot[] = Array.from({ length: 64 }, (_, i) => {
    const on = i === 31 || i === 32 || i === 40;
    return { i, t: i * 0.125, strength: 1, level: 0.8, on, chord: false, root: on ? 64 : -1, heard: on, backed: on };
  });
  const f = {
    flux: new Float32Array(2000), attack: new Float32Array(2000),
    rms: new Float32Array(2000).fill(0.1), loud: 0.1, activity: 1,
  };
  const grid = { beats: [], lines: [], period: 0.5 };
  const times = finishPitched(slots, f, new Float32Array(SR), [], grid, PROFILES.other, 0, 5).map((s) => s.t);
  assert.deepEqual(times, [32 * 0.125, 40 * 0.125]);
});

test('a fill in one repeat of a riff is not voted away', () => {
  const tones = quarters([RIFF, RIFF, RIFF, RIFF, RIFF, RIFF]);
  // An extra off-beat answer in the fourth bar only.
  const fill = 3 * 2 + 1.25;
  tones.push({ t: fill, len: 0.2, pitch: 74 });
  tones.sort((a, b) => a.t - b.t);
  assert.equal(near(chart(tones), fill).length, 1);
});

for (const lanes of [4, 5] as const) {
  test(`repeated bars sit on identical lanes (${lanes} lanes)`, () => {
    // A rising line that runs off the edge of the highway, then the same bar again.
    const a = [60, 64, 67, 72];
    const b = [74, 76, 79, 81];
    // One empty bar first: a note at 0 s has no attack to hear.
    const notes = chart(quarters([a, b, a, b, a, b]).map((n) => ({ ...n, t: n.t + 2 })), { lanes });
    const bar = (k: number) =>
      notes.filter((n) => n.spotTime > (k + 1) * 2 - 0.05 && n.spotTime < (k + 1) * 2 + 1.95).map((n) => n.lane).join();
    assert.equal(bar(2), bar(0));
    assert.equal(bar(4), bar(0));
    assert.equal(bar(5), bar(1));
    // Up in pitch is never left on screen, and the same pitch keeps its lane.
    const first = bar(0).split(',').map(Number);
    assert.equal(first.length, 4);
    for (let i = 1; i < first.length; i++) assert.ok(first[i] > first[i - 1], `rising bar: ${first}`);
  });
}

test('an octave overtone does not steer the lane', () => {
  const tones = quarters([RIFF, RIFF, RIFF, RIFF]);
  const clean = chart(tones);
  // The transcription also reports overtones on some notes.
  const ghosts = written(tones)
    .filter((_, i) => i % 3 === 0)
    .map((e) => ({ ...e, pitch: e.pitch! + 12 }));
  const noisy = chart(tones, { events: [...written(tones), ...ghosts].sort((a, b) => a.onset - b.onset) });
  assert.deepEqual(noisy.map((n) => n.lane), clean.map((n) => n.lane));
});

test('a part the transcriber found silent gets no highway from bleed', () => {
  const tones = quarters([RIFF, RIFF, RIFF, RIFF]);
  assert.equal(chart(tones, { events: [], extra: { transcribed: ['other'] } }).length, 0);
  // With no transcription at all it is still charted by ear.
  assert.ok(chart(tones, { events: [] }).length > 8);
});

test('analysis.json keeps which parts were transcribed', () => {
  const parsed = validateAnalysisJson({ duration: 10, events: { other: [] }, engines: { other: 'skipped-silent' } });
  assert.equal((parsed as { engines?: Record<string, string> }).engines?.other, 'skipped-silent');
});

/** Eight 16ths then quarters, at a given tempo. */
function run(bpm: number): { tones: Tone[]; times: number[] } {
  const beat = 60 / bpm;
  const tones = quarters([RIFF, RIFF], beat);
  const times = Array.from({ length: 8 }, (_, i) => 8 * beat + (i * beat) / 4);
  times.forEach((t, i) => tones.push({ t, len: beat / 5, pitch: [64, 66, 67, 69, 71, 72, 74, 76][i] }));
  tones.push(...quarters([RIFF], beat).map((n) => ({ ...n, t: n.t + 12 * beat })));
  return { tones, times };
}

test('slow songs keep a 16th run, fast songs stay on 8ths', () => {
  const slow = run(80);
  const notes = chart(slow.tones, { bpm: 80 });
  const got = slow.times.filter((t) => near(notes, t).length).length;
  assert.ok(got >= 6, `16ths at 80 BPM: ${got}/8`);
  const fast = chart(run(128).tones, { bpm: 128 }).map((n) => n.spotTime);
  for (let i = 1; i < fast.length; i++) assert.ok(fast[i] - fast[i - 1] > 0.17, `gap ${fast[i] - fast[i - 1]}`);
});

/** A three-note stab on each bar line, with room around it. */
const STABS: Tone[] = [0, 1, 2, 3, 4].flatMap((b) =>
  [60, 64, 67].map((pitch) => ({ t: b * 2, len: 0.3, pitch, amp: 0.15 }))
);

for (const lanes of [4, 5] as const) {
  test(`a full chord stab on the bar line is one hit per thumb (${lanes} lanes)`, () => {
    const notes = chart(STABS, { lanes });
    const hit = near(notes, 4);
    assert.equal(hit.length, 2);
    const side = (l: number) => l < lanes / 2;
    assert.notEqual(side(hit[0].lane), side(hit[1].lane));
    assert.ok(hit.every((n) => n.lane >= 0 && n.lane < lanes));
  });
}

test('a sustain does not outlast the written note because the stem keeps sounding', () => {
  // The audio rings for 3 s (bleed, reverb); the transcription says half a second.
  const tones = [0, 1, 2, 3].map((k) => ({ t: k * 4, len: 3.6, pitch: 64 }));
  const events = tones.map(({ t, pitch }) => ({ onset: t, offset: t + 0.7, pitch }));
  for (const n of chart(tones, { events })) assert.ok(n.length <= 1, `length ${n.length}`);
});

test('harder tiers keep the hand position of the "other" part', () => {
  const beat = 0.5;
  const events: SourceEvent[] = [];
  const notes: ChartNote[] = [];
  const lane: Record<number, number> = { 64: 1, 67: 2, 71: 3 };
  for (let b = 0; b < 16; b++) {
    for (let k = 0; k < 4; k++) {
      const t = (b * 4 + k) * beat;
      events.push({ onset: t, offset: t + 0.2, pitch: RIFF[k] });
      // The off-beat echoes the pitch just played.
      events.push({ onset: t + beat / 2, offset: t + 0.45, pitch: RIFF[k] });
      notes.push({ id: `n${b}_${k}`, stem: 'other', spotTime: t, lane: lane[RIFF[k]], type: 'tap', length: 0 });
    }
  }
  const beats = Array.from({ length: 66 }, (_, i) => i * beat);
  const song = {
    id: 's', title: 's', bpm: 120, duration: 33, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    sections: [], nativeLaneCount: 5,
    stems: { drums: [], bass: [], guitar: [], piano: [], other: notes },
  } as unknown as HighwaySong;
  const encore = arrangements(song, () => ({ other: events })).songs[2]!;
  const added = encore.stems.other.filter((n) => n.id.includes('_x'));
  assert.ok(added.length > 5, `added ${added.length}`);
  for (const n of added) {
    const e = events.find((x) => Math.abs(x.onset - n.spotTime) < 0.05)!;
    assert.equal(n.lane, lane[e.pitch!], `at ${n.spotTime}`);
  }
});

test('staccato notes stay taps however long the reverb rings', () => {
  const tones = quarters([RIFF, RIFF, RIFF, RIFF]);
  const events = tones.map(({ t, pitch }) => ({ onset: t, offset: t + 0.12, pitch, velocity: 80 }));
  const notes = chart(tones.map((n) => ({ ...n, len: 0.48 })), { events });
  assert.ok(notes.length > 8);
  assert.deepEqual(notes.filter((n) => n.type === 'hold'), []);
});

test('a synth pulse re-struck over a pad keeps every note', () => {
  const pulse: Tone[] = Array.from({ length: 32 }, (_, k) => ({ t: 2 + k * 0.25, len: 0.25, pitch: 64, amp: 0.1 }));
  const notes = chart([{ t: 2, len: 8, pitch: 40, amp: 0.15 }, ...pulse], { events: written(pulse) });
  assert.ok(notes.length >= 30, `kept ${notes.length}/32`);
});

test('a transcription that runs late by a constant amount still charts', () => {
  const tones = quarters([RIFF, RIFF, RIFF, RIFF]);
  const late = written(tones).map((e) => ({ ...e, onset: e.onset + 0.08, offset: e.offset! + 0.08 }));
  const notes = chart(tones, { events: late });
  assert.ok(notes.length >= 14, `kept ${notes.length}/16`);
});

test('swing is not mistaken for lag', () => {
  const events = Array.from({ length: 32 }, (_, k) => ({ onset: k * 0.25 + (k % 2 ? 0.08 : 0), pitch: 64 }));
  const lines = Array.from({ length: 80 }, (_, i) => i * 0.125);
  assert.deepEqual(alignOtherEvents(events, lines, 0.5), events);
});

test('a ghost note on top does not steer the lane', () => {
  const tones = quarters([[60, 62, 64, 65], [60, 62, 64, 65], [60, 62, 64, 65]]);
  const ghosts = written(tones).map((e) => ({ ...e, pitch: 86, velocity: 15 }));
  const noisy = chart(tones, { events: [...written(tones), ...ghosts] });
  assert.deepEqual(noisy.map((n) => n.lane), chart(tones).map((n) => n.lane));
});

test('a duplicate report keeps the louder velocity and the later end', () => {
  const [only, ...rest] = cleanOtherEvents([
    { onset: 1, offset: 1.2, pitch: 64, velocity: 30 },
    { onset: 1.01, offset: 2, pitch: 64, velocity: 100 },
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual([only.velocity, only.offset], [100, 2]);
});

test('an accented stab on a beat takes both thumbs, a plain one does not', () => {
  const stab = (t: number, velocity: number) =>
    [60, 64, 67].map((pitch) => ({ t, len: 0.3, pitch, amp: 0.15, velocity }));
  const tones = [1, 2, 3, 4].flatMap((b) => [
    ...stab(b * 2, 70), ...stab(b * 2 + 0.5, 120), ...stab(b * 2 + 1.25, 70),
  ]);
  const events = tones.map(({ t, len, pitch, velocity }) => ({ onset: t, offset: t + len, pitch, velocity }));
  const notes = chart(tones, { events });
  assert.equal(near(notes, 4.5).length, 2);
  assert.equal(near(notes, 5.25).length, 1);
});
