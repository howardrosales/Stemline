/** Hand-charting rules for piano (`charter/piano.ts`), on small synthesized stems. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';
import { PIANO_LIMITS, melodyNote, pianoHarmony, pianoStrokes } from './charter/piano';
import { getEffectiveLane } from './engine';
import { arrangements } from './tiers';
import type { ChartNote, HighwaySong, LaneCount } from './types';

interface Key {
  /** beats from the start of the bar */
  b: number;
  /** beats */
  len: number;
  p: number;
  v?: number;
}

const BARS = 8;
const START = 1;

/** Decaying struck strings, plus the events Transkun would report for them. */
function play(bpm: number, bar: (i: number) => Key[], laneCount: LaneCount) {
  const beat = 60 / bpm;
  const duration = START + BARS * 4 * beat + 1;
  const pcm = new Float32Array(Math.ceil(duration * SR));
  const events: SourceEvent[] = [];
  for (let i = 0; i < BARS; i++) {
    for (const { b, len, p, v = 80 } of bar(i)) {
      const t = START + (i * 4 + b) * beat;
      events.push({ onset: t, offset: t + len * beat, pitch: p, velocity: v });
      const hz = 440 * 2 ** ((p - 69) / 12);
      const n = Math.round((len * beat + 0.06) * SR);
      for (let k = 0; k < n; k++) {
        const x = (2 * Math.PI * hz * k) / SR;
        const env = Math.min(1, k / (0.004 * SR), (n - k) / (0.05 * SR)) * Math.exp(-k / SR / 0.9);
        const at = Math.round(t * SR) + k;
        if (at < pcm.length) pcm[at] += 0.25 * (v / 100) ** 1.5 * env * (Math.sin(x) + 0.5 * Math.sin(2 * x));
      }
    }
  }
  const beats = Array.from({ length: BARS * 4 + 2 }, (_, i) => START + i * beat);
  const downbeats = Array.from({ length: BARS }, (_, i) => START + i * 4 * beat);
  const result = chartSongFromAudio({
    pcm: { piano: pcm }, events: { piano: events }, bpm, beats, downbeats, duration, laneCount,
  });
  return { result, events, notes: result.stems.piano!, beat, duration };
}

/** Touches in time order: the lanes struck together. */
function touches(notes: readonly ChartNote[]) {
  const out: Array<{ t: number; lanes: number[] }> = [];
  for (const n of [...notes].sort((a, b) => a.spotTime - b.spotTime || a.lane - b.lane)) {
    const last = out[out.length - 1];
    if (last && n.spotTime - last.t < 0.005) last.lanes.push(n.lane);
    else out.push({ t: n.spotTime, lanes: [n.lane] });
  }
  return out;
}

/** Lanes of each bar, to compare repeats. */
function bars(notes: readonly ChartNote[], beat: number): string[] {
  return Array.from({ length: BARS }, (_, i) => {
    const from = START + i * 4 * beat;
    return touches(notes)
      .filter((x) => x.t >= from - 0.06 && x.t < from + 4 * beat - 0.06)
      .map((x) => `${Math.round((x.t - from) / (beat / 4))}:${x.lanes.join('')}`)
      .join(' ');
  });
}

const SCALE = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 77, 76, 74, 72];
const run16 = () => SCALE.map((p, i) => ({ b: i / 4, len: 0.22, p }));

for (const lanes of [4, 5] as const) {
  test(`piano speed limits hold on ${lanes} lanes`, () => {
    for (const bpm of [120, 150]) {
      for (const part of [run16, () => run16().map((k) => ({ ...k, p: 67 }))]) {
        const list = touches(play(bpm, part, lanes).notes);
        assert.ok(list.length >= BARS * 4, `${list.length} touches at ${bpm}`);
        let run = 1;
        let same = 1;
        for (let i = 1; i < list.length; i++) {
          const gap = list[i].t - list[i - 1].t;
          assert.ok(gap >= PIANO_LIMITS.minGap - 0.03, `gap ${gap} at ${bpm}`);
          run = gap < PIANO_LIMITS.fastGap ? run + 1 : 1;
          same = gap < PIANO_LIMITS.fastGap && list[i].lanes[0] === list[i - 1].lanes[0] ? same + 1 : 1;
          assert.ok(run <= PIANO_LIMITS.maxRun, `run of ${run} at ${bpm}`);
          assert.ok(same <= PIANO_LIMITS.maxRepeat, `${same} fast notes on one lane at ${bpm}`);
        }
      }
    }
  });

  test(`piano repeats a bar the same way on ${lanes} lanes`, () => {
    const melody = () => [60, 64, 67, 72, 71, 67, 64, 62].map((p, k) => ({ b: k / 2, len: 0.45, p }));
    const { notes, beat } = play(120, melody, lanes);
    assert.equal(new Set(bars(notes, beat).slice(1, -1)).size, 1, bars(notes, beat).join(' | '));
  });

  test(`a piano chord is one thumb each side on ${lanes} lanes, in the 4-lane view too`, () => {
    const triads = (i: number) => [0, 1, 2, 3].flatMap((b) =>
      [[48, 60, 64, 67], [53, 65, 69, 72], [55, 67, 71, 74], [57, 69, 72, 76]][i % 4].map((p) => ({ b, len: 0.9, p })));
    const chords = touches(play(100, triads, lanes).notes).filter((x) => x.lanes.length === 2);
    assert.ok(chords.length >= BARS * 3, `${chords.length} chords`);
    for (const c of chords) {
      const view = c.lanes.map((l) => getEffectiveLane(l, 4, lanes));
      assert.ok(view[0] < 2 && view[1] >= 2, `lanes ${c.lanes}`);
    }
  });
}

test('hands that only coincide make a two-thumb hit on the strong beats, not on every beat', () => {
  const ballad = () => [0, 1, 2, 3].flatMap((b) => [{ b, len: 0.9, p: 45 }, { b, len: 0.9, p: [72, 74, 76, 74][b] }]);
  const { notes, beat } = play(90, ballad, 5);
  const list = touches(notes);
  assert.equal(list.length, BARS * 4);
  for (const x of list) {
    const at = Math.round((x.t - START) / beat) % 4;
    assert.equal(x.lanes.length, at % 2 === 0 ? 2 : 1, `beat ${at + 1}`);
  }
});

test('ringing keys never make a chord, and the top note leads it', () => {
  const held: SourceEvent[] = [48, 60, 64, 67].map((pitch) => ({ onset: 1, offset: 3, pitch }));
  assert.deepEqual(pianoHarmony(held, 1), { root: 67, chord: true, dyad: false });
  assert.equal(pianoHarmony(held, 2).chord, false);
  assert.equal(melodyNote([48, 64, 76]), 64, 'an octave doubling on top does not steer');
});

test('a soft inner voice does not make its chord a ghost', () => {
  const [stroke] = pianoStrokes([
    { onset: 1, pitch: 60, velocity: 20 },
    { onset: 1.01, pitch: 72, velocity: 100 },
  ]);
  assert.equal(stroke.velocity, 100);
});

test('harder piano tiers keep each pitch on its Standard lane', () => {
  // Standard plays the quarters; the transcription also has the 8ths between them.
  const beat = 0.6;
  const pitches = [60, 60, 64, 64, 67, 67, 64, 64];
  const laneOf = new Map([[60, 0], [64, 2], [67, 4]]);
  const events: SourceEvent[] = Array.from({ length: BARS * 8 }, (_, i) => ({
    onset: START + (i * beat) / 2, offset: START + (i * beat) / 2 + 0.2, pitch: pitches[i % 8], velocity: 80,
  }));
  const notes: ChartNote[] = events.filter((_, i) => i % 2 === 0).map((e, i) => ({
    id: `s${i}`, stem: 'piano', spotTime: e.onset, lane: laneOf.get(e.pitch!)!, type: 'tap', length: 0,
  }));
  const song = {
    id: 'piano-tier', title: 't', artist: 'a', bpm: 100, duration: START + BARS * 4 * beat + 1,
    sections: [], nativeLaneCount: 5,
    beats: Array.from({ length: BARS * 4 + 1 }, (_, i) => START + i * beat),
    downbeats: Array.from({ length: BARS }, (_, i) => START + i * 4 * beat),
    stems: { drums: [], bass: [], guitar: [], piano: notes, other: [] },
  } as HighwaySong;
  const { songs } = arrangements(song, () => ({ piano: events }));
  const encore = songs[2];
  assert.ok(encore, 'there is a harder tier');
  const ids = new Set(encore.stems.piano.map((n) => n.id));
  assert.ok(notes.every((n) => ids.has(n.id)), 'Standard notes stay');

  const struck = new Set(notes.map((n) => n.spotTime));
  // Two-thumb accents share a Standard note's time; only new strikes are checked.
  const added = encore.stems.piano.filter((n) => !struck.has(n.spotTime));
  assert.ok(added.length > 0);
  for (const n of added) {
    const pitch = events.find((e) => Math.abs(e.onset - n.spotTime) < 0.05)!.pitch!;
    assert.equal(n.lane, laneOf.get(pitch), `pitch ${pitch} at ${n.spotTime}`);
  }
});
