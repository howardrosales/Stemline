/** Hand-charting rules for guitar, on small synthesized stems. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import { GUITAR_LIMITS } from './charter/bass';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';
import { GUITAR_CHORDS_REVISION } from './charter/charterVersion';
import {
  BUSY_RELEASE_SEC, CHORD_SHAPES, OLD_CHORD_SHAPES, MIN_SUSTAIN_SEC, RELEASE_SEC, chordShapeMap, isLegato, strokeAt, voicingOf,
} from './charter/guitar';
import { relaneNotes } from './laneLayout';
import { arrangements } from './tiers';
import { validateAnalysisJson } from '../audio/zip/analysis';
import type { ChartNote, HighwaySong, LaneCount } from './types';

interface Stroke {
  t: number;
  len: number;
  pitches: number[];
  /** Slurred: fades in, so there is no pick attack. */
  soft?: boolean;
}

/** `bars` bars of 4/4, starting at 1 s. `bar` lists [16th, pitches, length in 16ths, soft]. */
function part(bpm: number, bars: number, bar: Array<[number, number[], number?, boolean?]>) {
  const six = 15 / bpm;
  const strokes: Stroke[] = [];
  for (let k = 0; k < bars; k++) {
    for (const [at, pitches, len = 1, soft] of bar) {
      strokes.push({ t: 1 + (k * 16 + at) * six, len: len * six * 0.95, pitches, soft });
    }
  }
  return { bpm, strokes, duration: 2 + bars * 16 * six, bars };
}

/** Picked strings: a few harmonics, a click on the attack and a slow decay. */
function render(strokes: Stroke[], duration: number, decay = 1.5): Float32Array {
  const pcm = new Float32Array(Math.round(duration * SR));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const { t, len, pitches, soft } of strokes) {
    for (const pitch of pitches) {
      const hz = 440 * 2 ** ((pitch - 69) / 12);
      const start = Math.round(t * SR);
      const n = Math.round(len * SR);
      for (let i = 0; i < n && start + i < pcm.length; i++) {
        const edge = Math.min(1, i / ((soft ? 0.02 : 0.003) * SR), (n - i) / (0.01 * SR));
        const x = (2 * Math.PI * hz * i) / SR;
        let v = 0;
        for (let h = 1; h <= 6; h++) v += Math.sin(h * x) / h;
        const click = !soft && i < 200 ? noise() * 0.8 : 0;
        pcm[start + i] += (0.18 * edge * Math.exp(-i / SR / decay) * (v + click)) / Math.sqrt(pitches.length);
      }
    }
  }
  return pcm;
}

const transcribed = (strokes: Stroke[]): SourceEvent[] =>
  strokes.flatMap((s) => s.pitches.map((pitch) => ({ onset: s.t, offset: s.t + s.len, pitch, velocity: 80 })));

function chart(
  song: ReturnType<typeof part>,
  laneCount: LaneCount = 4,
  events = transcribed(song.strokes),
  pcm = render(song.strokes, song.duration),
) {
  const beat = 60 / song.bpm;
  const notes = chartSongFromAudio({
    pcm: { guitar: pcm },
    events: { guitar: events },
    bpm: song.bpm,
    beats: Array.from({ length: song.bars * 4 + 1 }, (_, i) => 1 + i * beat),
    downbeats: Array.from({ length: song.bars }, (_, i) => 1 + i * 4 * beat),
    duration: song.duration,
    laneCount,
  }).stems.guitar!;
  const byTime = new Map<number, typeof notes>();
  for (const n of notes) byTime.set(n.spotTime, [...(byTime.get(n.spotTime) ?? []), n]);
  return [...byTime].sort((a, b) => a[0] - b[0]).map(([t, list]) => ({ t, list, lanes: list.map((n) => n.lane).join() }));
}

const run16 = (pitches: number[]) =>
  Array.from({ length: 16 }, (_, i) => [i, [pitches[i % pitches.length]]] as [number, number[]]);
const eighths = (pitches: number[]) => pitches.map((p, i) => [i * 2, [p], 2] as [number, number[], number]);

for (const [name, song] of [
  ['a 16th solo at 150 BPM', part(150, 8, run16([64, 66, 67, 69]))],
  ['a 16th solo at 120 BPM', part(120, 8, run16([64, 67, 71, 67]))],
  ['a 16th tremolo at 130 BPM', part(130, 8, run16([64]))],
] as const) {
  test(`two thumbs can play ${name}`, () => {
    for (const lanes of [4, 5] as const) {
      const out = chart(song, lanes);
      const { minGap, burst, sustained, fastGap, maxRun, maxRepeat } = GUITAR_LIMITS;
      let run = 1;
      let jack = 1;
      out.forEach((o, i) => {
        const prev = out[i - 1];
        // Notes move onto their attacks after thinning: allow that much.
        if (prev) assert.ok(o.t - prev.t >= minGap - 0.02, `gap ${o.t - prev.t}`);
        const fast = prev && o.t - prev.t < fastGap;
        run = fast ? run + 1 : 1;
        jack = fast && prev.lanes === o.lanes ? jack + 1 : 1;
        assert.ok(run <= maxRun, `run of ${run}`);
        assert.ok(jack <= maxRepeat, `${jack} in a row on one lane`);
        assert.ok(out.filter((x) => x.t >= o.t && x.t < o.t + 0.98).length <= burst);
        assert.ok(out.filter((x) => x.t >= o.t && x.t < o.t + 3.98).length <= sustained * 4);
      });
      assert.ok(out.length / (song.duration - 2) > 3.5, 'still a challenge');
    }
  });
}

test('a single-note line is not charted as chords, and legato notes are kept', () => {
  const notes = [60, 62, 64, 65, 67, 65, 64, 62];
  const song = part(120, 8, notes.map((p, i) => [i * 2, [p], 2, i % 2 === 1]));
  const out = chart(song);
  assert.equal(out.length, song.strokes.length);
  for (const o of out) assert.equal(o.list.length, 1);
});

test('chord stabs stay chords and the chugged note between them stays single', () => {
  const song = part(116, 8, [
    [0, [40, 47, 52], 4], [4, [40], 2], [6, [40], 2], [8, [40, 47, 52], 4], [12, [40], 2], [14, [40], 2],
  ]);
  const out = chart(song);
  assert.equal(out.length, song.strokes.length);
  out.forEach((o, i) => assert.equal(o.list.length, song.strokes[i].pitches.length > 1 ? 2 : 1, `stroke ${i}`));
});

test('a chord the transcriber only half hears is still charted the same way', () => {
  const song = part(110, 12, [[0, [40, 47], 4], [8, [43, 50], 4]]);
  // Every third stroke loses its fifth.
  let k = 0;
  const events = transcribed(song.strokes).filter((e) => !((e.pitch === 47 || e.pitch === 50) && k++ % 3 === 0));
  for (const o of chart(song, 4, events)) assert.equal(o.list.length, 2);
});

test('the same note keeps its lane, higher is further right, and repeats look alike', () => {
  const riff = [52, 55, 57, 55, 59, 57, 55, 52];
  for (const lanes of [4, 5] as const) {
    const out = chart(part(140, 8, eighths(riff)), lanes);
    const bars = Array.from({ length: 8 }, (_, b) => out.slice(b * 8, b * 8 + 8).map((o) => Number(o.lanes)));
    for (const bar of bars) assert.deepEqual(bar, bars[0]);
    riff.forEach((p, i) =>
      riff.forEach((q, j) => {
        if (p === q) assert.equal(bars[0][i], bars[0][j]);
        else if (p < q) assert.ok(bars[0][i] < bars[0][j], `${p} left of ${q}`);
      })
    );
  }
});

test('a chord left to ring into a rest is held', () => {
  for (const o of chart(part(120, 6, [[0, [45, 52, 57], 8]]))) assert.equal(o.list[0].type, 'hold');
});

test('one stroke is one note or one chord; overtones and neighbours are not', () => {
  const events: SourceEvent[] = [
    { onset: 1, offset: 1.1, pitch: 60 },
    { onset: 1.06, offset: 1.2, pitch: 67 },
  ];
  assert.equal(strokeAt(events, 1).length, 1);
  assert.equal(voicingOf([40, 47, 52]), 'chord');
  assert.equal(voicingOf([40]), 'single');
  assert.equal(voicingOf([40, 52]), undefined);
});

test('only a fretting-hand move out of one note counts as a hammer-on', () => {
  const after = (pitch: number, start = 1.25): SourceEvent[] => [
    { onset: 1, offset: 1.25, pitch: 60 },
    { onset: start, offset: start + 0.2, pitch },
  ];
  assert.ok(isLegato(after(62), 1.25, 0.05));
  assert.ok(!isLegato(after(60), 1.25, 0.05), 'same note');
  assert.ok(!isLegato(after(72), 1.25, 0.05), 'octave ghost');
  assert.ok(!isLegato(after(62, 1.6), 1.6, 0.05), 'picked after a rest');
});

/** Eight bars of one riff, with bars 4 and 8 replaced. */
function withVariation(bpm: number, riff: number[], other: Array<[number, number[], number?]>) {
  const song = part(bpm, 8, eighths(riff));
  const six = 15 / bpm;
  const varied = part(bpm, 1, other).strokes;
  const inBar = (t: number, bar: number) => t >= 1 + bar * 16 * six - 0.01 && t < 1 + (bar + 1) * 16 * six - 0.01;
  const strokes = song.strokes.filter((s) => !inBar(s.t, 3) && !inBar(s.t, 7));
  for (const bar of [3, 7]) strokes.push(...varied.map((s) => ({ ...s, t: s.t + bar * 16 * six })));
  return { ...song, strokes: strokes.sort((a, b) => a.t - b.t) };
}

const barOfOutput = <T extends { t: number }>(out: T[], bpm: number, bar: number) =>
  out.filter((o) => Math.floor((o.t - 1 + 0.05) / (240 / bpm)) === bar);

test('a turnaround keeps its own notes instead of copying the usual bar', () => {
  const riff = [52, 55, 57, 55, 59, 57, 55, 52];
  const turn = eighths([52, 55, 57, 55, 59, 57, 62, 65]);
  for (const lanes of [4, 5] as const) {
    const out = chart(withVariation(130, riff, turn), lanes);
    const [usual, last] = [0, 3].map((b) => barOfOutput(out, 130, b).map((o) => Number(o.lanes)));
    assert.notDeepEqual(last, usual);
    assert.ok(last[7] > last[6] && last[6] > last[5], `the climb goes right: ${last}`);
  }
});

test('a fill played in one repeat is charted', () => {
  const riff = [52, 55, 57, 55, 59, 57, 55, 52];
  const fill: Array<[number, number[], number?]> = [...eighths(riff), [9, [60]], [11, [62]]];
  const out = chart(withVariation(120, riff, fill));
  assert.equal(barOfOutput(out, 120, 0).length, 8);
  assert.equal(barOfOutput(out, 120, 3).length, 10);
});

test('a 16th pickup is kept, and the stab after it is one thumb when there is no time for two', () => {
  const song = part(140, 4, [
    [0, [40, 47], 2], [4, [40], 2], [7, [40]], [8, [43, 50], 2], [12, [40], 2], [15, [40]],
  ]);
  const out = chart(song);
  for (let bar = 0; bar < 4; bar++) {
    const sizes = barOfOutput(out, 140, bar).map((o) => o.list.length);
    // Every stroke is there. The first stab has room; the one 107 ms after a pickup does not.
    assert.equal(sizes.length, 6, `bar ${bar}`);
    assert.equal(sizes[3], 1, `bar ${bar}`);
  }
  // The chugged root sits under its chord.
  assert.equal(out[1].list[0].lane, Math.min(...out[0].list.map((n) => n.lane)));
});

test('a chord does not open a 16th run', () => {
  const out = chart(part(120, 4, [[0, [40, 47]], [1, [43]], [2, [45]], [3, [47]], [8, [45, 52], 4]]));
  for (let bar = 0; bar < 4; bar++) {
    assert.deepEqual(barOfOutput(out, 120, bar).map((o) => o.list.length), [1, 1, 1, 1, 2]);
  }
});

test('harder tiers keep one note on one lane within a bar', () => {
  const full: Array<[number, number[], number?]> = [
    [0, [40]], [2, [43]], [3, [45]], [4, [47]], [6, [45]], [7, [43]], [8, [40]], [10, [43]], [11, [45]],
    [12, [47, 54]], [14, [50]], [15, [52]],
  ];
  for (const lanes of [4, 5] as const) {
    const heard = part(100, 16, full);
    // Standard is charted from the beats only; the rest is there to be added.
    const sparse = part(100, 16, full.filter(([at]) => at % 4 === 0 || at === 6));
    const beat = 60 / 100;
    const guitar = chartSongFromAudio({
      pcm: { guitar: render(sparse.strokes, sparse.duration) },
      events: { guitar: transcribed(sparse.strokes) },
      bpm: 100,
      beats: Array.from({ length: 65 }, (_, i) => 1 + i * beat),
      downbeats: Array.from({ length: 16 }, (_, i) => 1 + i * 4 * beat),
      duration: sparse.duration,
      laneCount: lanes,
    }).stems.guitar!;
    const song: HighwaySong = {
      id: 'riff', title: 'riff', bpm: 100, duration: heard.duration, nativeLaneCount: lanes,
      beats: Array.from({ length: 65 }, (_, i) => 1 + i * beat),
      downbeats: Array.from({ length: 16 }, (_, i) => 1 + i * 4 * beat),
      sections: [{ label: 'chorus', start: 0, end: heard.duration }],
      stems: { drums: [], bass: [], guitar, piano: [] },
    };
    const { songs, available } = arrangements(song, () => ({ guitar: transcribed(heard.strokes) }));
    assert.ok(available.length > 1, 'a harder tier exists');
    for (const tier of available.slice(1)) {
      const notes = songs[tier]!.stems.guitar;
      for (let bar = 0; bar < 16; bar++) {
        const seen = new Map<number, number>();
        for (const stroke of heard.strokes) {
          if (Math.floor((stroke.t - 1 + 0.05) / (4 * beat)) !== bar) continue;
          const at = notes.filter((n) => Math.abs(n.spotTime - stroke.t) < 0.05);
          // Two notes at once are a two-thumb accent, not a hand position.
          if (at.length !== 1 || stroke.pitches.length !== 1) continue;
          const [pitch] = stroke.pitches;
          assert.equal(at[0].lane, seen.get(pitch) ?? at[0].lane, `tier ${tier} bar ${bar} pitch ${pitch}`);
          seen.set(pitch, at[0].lane);
        }
      }
    }
  }
});

/* ------------------------------- chord shapes ------------------------------ */

const strokes = (...roots: number[]) => roots.map((root) => ({ root }));

/** Where a shape sits on the highway: the middle of its two lanes. */
const height = (shape: readonly number[]) => (shape[0] + shape[1]) / 2;

test('the chord ladder climbs: every rung sits right of the one below, on 4 and on 5 lanes', () => {
  for (const lanes of [4, 5] as const) {
    CHORD_SHAPES[lanes].forEach(([a, b], i) => {
      assert.ok(a < b && a >= 0 && b < lanes, `${lanes} lanes: ${a},${b}`);
      if (i) assert.ok(height(CHORD_SHAPES[lanes][i]) > height(CHORD_SHAPES[lanes][i - 1]));
    });
  }
});

test('chords are placed by the pitch actually played', () => {
  for (const lanes of [4, 5] as const) {
    // G, D, Em, C: E is lowest, then G, C, D.
    const map = chordShapeMap(strokes(43, 50, 40, 48), lanes);
    const rungs = [40, 43, 48, 50].map((p) => height(map.get(p % 12)!));
    assert.deepEqual(rungs, [...rungs].sort((a, b) => a - b));
    assert.equal(new Set(rungs).size, 4);
    // Drop D: the low D is the leftmost chord, not the rightmost.
    const drop = chordShapeMap(strokes(38, 43, 45), lanes);
    assert.deepEqual(drop.get(38 % 12), CHORD_SHAPES[lanes][0]);
  }
});

test('with more chords than rungs, neighbours never played together share, and none goes backwards', () => {
  const chords = [40, 41, 43, 45, 47, 48, 50];
  // F and G are the only neighbours in pitch that the song never changes between (bar A-B).
  const song = [40, 41, 45, 43, 47, 48, 50, 40, 43, 47, 45, 48, 40, 50];
  const map = chordShapeMap(strokes(...song), 4);
  const rungs = chords.map((p) => height(map.get(p % 12)!));
  assert.deepEqual(rungs, [...rungs].sort((a, b) => a - b));
  assert.equal(new Set(rungs).size, 5);
});

test('a chord progression is charted two-thumbed, and each chord keeps its shape on the other lane count', () => {
  const chords = [43, 50, 40, 48].map((r) => [r, r + 7, r + 12]);
  const song = part(100, 8, [[0, chords[0], 4], [4, chords[1], 4], [8, chords[2], 4], [12, chords[3], 4]]);
  for (const lanes of [4, 5] as const) {
    const other = lanes === 4 ? 5 : 4;
    const native = chart(song, lanes);
    const notes = native.flatMap((o) => o.list);
    const downbeats = Array.from({ length: 8 }, (_, i) => 1 + i * 2.4);
    const view = relaneNotes(notes, lanes, other, 'guitar', downbeats, true, true);
    const seen = [new Set<string>(), new Set<string>()];
    for (const o of native) {
      const there = view.filter((n) => Math.abs(n.spotTime - o.t) < 0.005).map((n) => n.lane).sort();
      const here = o.list.map((n) => n.lane).sort();
      assert.equal(new Set(here).size, 2, `${here}`);
      assert.equal(new Set(there).size, 2, `${there}`);
      seen[0].add(here.join());
      seen[1].add(there.join());
    }
    assert.deepEqual(seen.map((s) => s.size), [4, 4]);
  }
});

test('the other lane count never stacks a fourth fast guitar note on one lane', () => {
  // Slow moves between the other neighbours, so 4 lanes merge lanes 1 and 2 ...
  const slow = [0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 2, 3, 2, 3, 2, 3, 4, 3, 4, 3, 4, 3, 4];
  // ... which turns this run of 16ths into one note hammered six times.
  const fast = [1, 2, 1, 2, 1, 2];
  const notes: ChartNote[] = [...slow, ...fast].map((lane, i) => ({
    id: `g${i}`, stem: 'guitar', lane, type: 'tap', length: 0,
    spotTime: i < slow.length ? 1 + i * 0.5 : 20 + (i - slow.length) * 0.12,
  }));
  const longest = (out: ChartNote[]) => {
    let run = 1;
    let max = 1;
    for (let i = 1; i < out.length; i++) {
      const fastPair = out[i].spotTime - out[i - 1].spotTime < GUITAR_LIMITS.fastGap;
      max = Math.max(max, (run = fastPair && out[i].lane === out[i - 1].lane ? run + 1 : 1));
    }
    return max;
  };
  const before = relaneNotes(notes, 5, 4, 'guitar', [1]);
  const after = relaneNotes(notes, 5, 4, 'guitar', [1], true, true);
  assert.ok(longest(before) > GUITAR_LIMITS.maxRepeat, 'the case really does merge');
  assert.ok(longest(after) <= GUITAR_LIMITS.maxRepeat);
  assert.deepEqual(after.map((n) => [n.id, n.spotTime]), before.map((n) => [n.id, n.spotTime]));
});

test('charts from before the new shapes keep their old other-lane-count view', () => {
  const chord: ChartNote[] = [0, 2].map((lane) => ({ id: `g${lane}`, stem: 'guitar', spotTime: 1, lane, type: 'tap', length: 0 }));
  const lanes = (shapes: boolean) => relaneNotes(chord, 5, 4, 'guitar', [1], false, shapes).map((n) => n.lane);
  assert.deepEqual(lanes(false), [0, 1]);
  assert.deepEqual(lanes(true), [0, 2]);
  assert.ok(GUITAR_CHORDS_REVISION > 19);
});

test('a chart made with the old chord shapes keeps them on the other lane count', () => {
  const chord: ChartNote[] = [0, 3].map((lane) => ({ id: `g${lane}`, stem: 'guitar', spotTime: 1, lane, type: 'tap', length: 0 }));
  // 1+4 was the third of four shapes (1+5 on five lanes).
  const view = relaneNotes(chord, 4, 5, 'guitar', [1], false, true, false, true);
  assert.deepEqual(view.map((n) => n.lane), [OLD_CHORD_SHAPES[5][2][0], OLD_CHORD_SHAPES[5][2][1]]);
});

test('a single note the transcription heard is never guessed into a chord', () => {
  // The first note's neighbour is a 16th away, which leaves its pitch without a vote.
  const song = part(100, 8, [[0, [52], 2], [4, [55], 1], [5, [57], 1], [8, [52], 4]]);
  for (const o of chart(song)) assert.equal(o.list.length, 1);
});

test('a 16th run keeps moving: a new pitch is never a repeat on the same lane', () => {
  const pitches = [64, 66, 67, 69, 66, 67, 69, 71, 67, 69, 71, 72, 69, 71, 72, 74];
  const out = chart(part(110, 4, run16(pitches)));
  out.forEach((o, i) => {
    // Across a position change the hand may land where it just was; inside a beat it may not.
    if (i % 4) assert.notEqual(o.lanes, out[i - 1].lanes, `note ${i}`);
  });
});

/* ------------------------- sustains and quiet parts ------------------------ */

const fading = (song: ReturnType<typeof part>, decay: number, laneCount: LaneCount = 4) =>
  chart(song, laneCount, transcribed(song.strokes), render(song.strokes, song.duration, decay));

test('a written whole note is held while it is still audible, however fast it fades', () => {
  for (const bpm of [70, 120, 180]) {
    const bar = 240 / bpm;
    for (const o of fading(part(bpm, 6, [[0, [40, 47, 52], 16]]), 0.6)) {
      assert.ok(o.list.every((n) => n.type === 'hold'), `tap at ${bpm} BPM`);
      assert.ok(o.list[0].length >= Math.min(1.2, bar * 0.7), `${o.list[0].length}s of a ${bar}s bar`);
    }
  }
});

test('quarter notes are taps at speed and sustains when slow', () => {
  const bar: Array<[number, number[], number]> = [[0, [52], 4], [4, [55], 4], [8, [57], 4], [12, [55], 4]];
  // The very last note has nothing after it, so it may ring out.
  for (const o of chart(part(120, 6, bar)).slice(0, -1)) assert.equal(o.list[0].type, 'tap');
  for (const o of chart(part(80, 6, bar))) assert.equal(o.list[0].type, 'hold');
});

test('a sustain leaves the thumbs time to move, more when both are busy', () => {
  for (const bpm of [90, 150, 185]) {
    for (const lanes of [4, 5] as const) {
      const song = part(bpm, 8, [[0, [40, 47], 8], [8, [52], 8]]);
      const out = chart(song, lanes);
      let held = 0;
      out.forEach((o, i) => {
        const next = out[i + 1];
        const len = o.list[0].length;
        if (!len) return;
        held++;
        assert.ok(len >= MIN_SUSTAIN_SEC - 0.07, `stub of ${len}s`);
        const both = o.list.length > 1 || (next?.list.length ?? 0) > 1;
        if (next) assert.ok(next.t - o.t - len >= (both ? BUSY_RELEASE_SEC : RELEASE_SEC) - 0.002);
      });
      assert.ok(held >= 8, `only ${held} sustains at ${bpm} BPM`);
    }
  }
});

test('the same bar is held the same way every time', () => {
  const out = fading(part(95, 12, [[0, [45, 52], 6], [6, [52], 2], [8, [50], 5], [14, [48], 2]]), 0.5);
  const bars = Array.from({ length: 12 }, (_, b) =>
    barOfOutput(out, 95, b).map((o) => Math.round(o.list[0].length / (15 / 95))));
  for (const bar of bars) assert.deepEqual(bar, bars[0]);
});

test('a quiet verse under a loud chorus is still charted', () => {
  const verse = part(100, 4, eighths([52, 55, 59, 55, 52, 55, 59, 64]));
  const chorus = part(100, 4, eighths([40, 40, 40, 40, 40, 40, 40, 40]));
  const later = chorus.strokes.map((s) => ({ ...s, t: s.t + 4 * 2.4 }));
  const strokes = [...verse.strokes, ...later];
  const song = { bpm: 100, bars: 8, strokes, duration: 2 + 8 * 2.4 };
  const loud = render(later, song.duration);
  // -16 dB: far under the usual gate.
  const pcm = render(verse.strokes, song.duration).map((v, i) => v * 0.15 + loud[i]);
  const played = chart(song, 4, transcribed(strokes), pcm).filter((o) => o.t < 1 + 4 * 2.4 - 0.1);
  assert.equal(played.length, verse.strokes.length);
  // With no transcription there is no second witness, so bleed stays out.
  const bare = chart(song, 4, [], pcm).filter((o) => o.t < 1 + 4 * 2.4 - 0.1);
  assert.equal(bare.length, 0);
});

test('a downbeat chord keeps both notes after a pickup when there is time for it', () => {
  // 180 BPM is charted on a 90 BPM grid: the pickup is 167 ms before the chord.
  const out = chart(part(180, 8, [[0, [40, 47], 4], [6, [52], 2], [8, [45, 52], 4], [14, [57], 2]]));
  for (const o of out) {
    const onBeat = Math.abs(((o.t - 1) / (60 / 180)) % 4) < 0.1 || Math.abs((((o.t - 1) / (60 / 180)) % 4) - 4) < 0.1;
    if (onBeat) assert.equal(o.list.length, 2, `single at ${o.t.toFixed(2)}`);
  }
});

/* ----------------------------- second witness ------------------------------ */

/** Eight bars of 8ths, no two alike; the first transcriber loses bars 4 to 6. */
function missedPassage() {
  const climb = [52, 55, 57, 59, 62, 64, 67, 69];
  const song = part(110, 8, eighths(climb));
  // Each bar starts somewhere else in the climb, so no repeat can fill a gap.
  song.strokes.forEach((s, i) => (s.pitches = [climb[(i + Math.floor(i / 8) * 3) % 8] + (Math.floor(i / 8) % 3)]));
  const lost = (s: Stroke) => s.t >= 1 + 3 * (240 / 110) - 0.01 && s.t < 1 + 6 * (240 / 110) - 0.01;
  return { song, heard: transcribed(song.strokes.filter((s) => !lost(s))), rest: song.strokes.filter(lost) };
}

function chartWithWitness(
  song: ReturnType<typeof part>,
  events: SourceEvent[],
  candidates: SourceEvent[],
  laneCount: LaneCount = 4,
  pcm = render(song.strokes, song.duration),
) {
  const beat = 60 / song.bpm;
  return chartSongFromAudio({
    pcm: { guitar: pcm },
    events: { guitar: events },
    candidates: { guitar: candidates },
    bpm: song.bpm,
    beats: Array.from({ length: song.bars * 4 + 1 }, (_, i) => 1 + i * beat),
    downbeats: Array.from({ length: song.bars }, (_, i) => 1 + i * 4 * beat),
    duration: song.duration,
    laneCount,
  }).stems.guitar!;
}

test('a passage the first transcriber missed still follows the melody', () => {
  const { song, heard, rest } = missedPassage();
  for (const lanes of [4, 5] as const) {
    // With the second model's notes, and with neither model (pitch from the audio).
    for (const candidates of [transcribed(rest), []]) {
      const notes = chartWithWitness(song, heard, candidates, lanes);
      for (const bar of [3, 4, 5]) {
        const inBar = notes.filter((n) => Math.floor((n.spotTime - 1 + 0.05) / (240 / 110)) === bar);
        assert.equal(inBar.length, 8);
        const lanesInOrder = inBar.sort((a, b) => a.spotTime - b.spotTime).map((n) => n.lane);
        assert.ok(new Set(lanesInOrder).size >= 3, `bar ${bar} sits on ${lanesInOrder}`);
      }
    }
  }
});

test('the second transcriber names notes but never adds one', () => {
  const { song, heard } = missedPassage();
  // It claims a note on every 16th; the audio only plays 8ths.
  const six = 15 / 110;
  const extra = Array.from({ length: 64 }, (_, i) => ({ onset: 1 + (2 * i + 1) * six, offset: 1 + (2 * i + 2) * six, pitch: 76 }));
  const count = (c: SourceEvent[]) => chartWithWitness(song, heard, c).length;
  assert.equal(count(extra), count([]));
});

test('a chord only the second transcriber wrote is charted as a chord', () => {
  const song = part(100, 8, [[0, [40, 47], 4], [8, [43, 50], 4]]);
  const late = (e: SourceEvent) => e.onset > 1 + 4 * 2.4 - 0.05;
  const all = transcribed(song.strokes);
  const notes = chartWithWitness(song, all.filter((e) => !late(e)), all.filter(late));
  assert.equal(notes.length, song.strokes.length * 2);
});

test('the second transcriber’s release holds a fading note the first one missed', () => {
  const song = part(120, 6, [[0, [52], 16]]);
  const all = transcribed(song.strokes);
  const late = (e: SourceEvent) => e.onset > 1 + 3 * 2 - 0.05;
  const pcm = render(song.strokes, song.duration, 0.6);
  const notes = chartWithWitness(song, all.filter((e) => !late(e)), all.filter(late), 4, pcm);
  assert.equal(notes.length, 6);
  for (const n of notes) assert.equal(n.type, 'hold', `tap at ${n.spotTime}`);
});

test('a trill with room to spare is split between the two thumbs', () => {
  const trill: Array<[number, number[]]> = [[8, [64]], [9, [67]], [10, [64]], [11, [67]]];
  const song = part(116, 8, [[0, [52], 4], [4, [52], 4], ...trill, [12, [52], 4]]);
  for (const lanes of [4, 5] as const) {
    const out = chart(song, lanes);
    assert.equal(out.length, song.strokes.length);
    const [a, b] = barOfOutput(out, 116, 1).slice(2, 4).map((o) => Number(o.lanes));
    assert.ok(a < b, 'higher is still further right');
    // One lane on each half; the middle of five serves either thumb.
    assert.ok(a <= Math.floor((lanes - 1) / 2) && b >= Math.ceil((lanes - 1) / 2), `trill on ${a} and ${b} of ${lanes}`);
  }
});

test('analysis.json keeps the second transcriber’s bass and guitar notes, checked', () => {
  const note = { onset: 1, offset: 1.5, pitch: 52 };
  const read = (candidates: unknown) => validateAnalysisJson({ duration: 10, events: {}, candidates }).candidates;
  assert.deepEqual(read({ guitar: [note, { onset: 2 }, null], piano: [note] }), { guitar: [note] });
  assert.deepEqual(read({ bass: [note], guitar: [note] }), { bass: [note], guitar: [note] });
  assert.equal(read(undefined), undefined);
  assert.equal(read({ guitar: 'x' }), undefined);
});

/* ------------------------------ weak re-strikes ---------------------------- */

test('a riff on one note survives weak re-picks over the ringing string', () => {
  const song = part(120, 6, [0, 2, 4, 6, 8, 10, 12, 14].map((at) => [at, [40], 2] as [number, number[], number]));
  // Only each beat has an attack; the notes between ring on at the same level.
  const pcm = render(song.strokes.filter((_, i) => i % 2 === 0).map((s) => ({ ...s, len: s.len * 2 })), song.duration);
  // The string is let go a moment before each re-pick.
  const events = transcribed(song.strokes.map((s) => ({ ...s, len: s.len * 0.8 })));
  assert.equal(chart(song, 4, events, pcm).length, song.strokes.length);
  // A joined piece with no attack, heard by one model only, is the note ringing.
  const joined = transcribed(song.strokes.map((s) => ({ ...s, len: s.len / 0.95 + 0.01 })));
  assert.ok(chart(song, 4, joined, pcm).length < song.strokes.length);
  // Both models hearing it is evidence enough.
  assert.equal(chart(song, 4, joined.map((e) => ({ ...e, agree: 2 as const })), pcm).length, song.strokes.length);
});

test('a busy song is charted busy: 16ths at 140 BPM are not halved', () => {
  const song = part(140, 4, run16([64, 66, 67, 69]));
  assert.ok(chart(song).length >= song.strokes.length * 0.9);
});

/* ------------------------------ chords and holds ---------------------------- */

test('a full chord is two notes, on the downbeat too', () => {
  const song = part(100, 6, [[0, [40, 47, 56], 4], [8, [40, 47, 56], 4]]);
  for (const lanes of [4, 5] as const) {
    for (const o of chart(song, lanes)) assert.equal(o.list.length, 2);
  }
});

test('a note ringing under a melody stays held, and a chord over it becomes one note', () => {
  const song = part(100, 6, [[0, [40], 14], [4, [64]], [6, [67]], [8, [55, 62], 2], [12, [64]]]);
  for (const lanes of [4, 5] as const) {
    const bar = barOfOutput(chart(song, lanes), 100, 2);
    const held = bar[0].list[0];
    assert.equal(held.type, 'hold');
    assert.ok(held.length > bar[3].t - bar[0].t, 'still held under the chord');
    assert.equal(bar[3].list.length, 1);
    assert.notEqual(bar[3].list[0].lane, held.lane);
  }
});

test('single notes in a 16th run do not turn a stab on the same root into one note', () => {
  const run = Array.from({ length: 16 }, (_, i) => [i, [i % 2 ? 45 : 43]] as [number, number[]]);
  const stabs: Array<[number, number[], number]> = [[0, [43, 50], 4], [8, [43, 50], 4]];
  const song = part(110, 4, stabs);
  const solo = part(110, 4, run).strokes.map((s) => ({ ...s, t: s.t + song.duration - 1 }));
  const strokes = [...song.strokes, ...solo];
  const out = chart({ bpm: 110, bars: 9, strokes, duration: song.duration + 12 });
  assert.equal(out[0].list.length, 2);
});

test('a short note under a ringing chord does not borrow its ring as a sustain', () => {
  // E5 let ring for the bar, short melody notes over it.
  const song = part(100, 6, [[0, [40, 47], 16], [4, [64], 2], [8, [67], 2], [12, [69], 2]]);
  for (const lanes of [4, 5] as const) {
    const bar = barOfOutput(chart(song, lanes), 100, 2);
    assert.ok(bar[1].list.every((n) => n.type === 'tap'), 'the melody note is a tap');
  }
});

test('a ringing chord under a melody keeps one of its voices held', () => {
  const song = part(100, 6, [[0, [40, 47], 16], [4, [64], 2], [8, [67], 2], [12, [69], 2]]);
  for (const lanes of [4, 5] as const) {
    const bar = barOfOutput(chart(song, lanes), 100, 2);
    const chord = bar[0].list;
    assert.equal(chord.length, 2);
    assert.equal(chord.filter((n) => n.type === 'hold').length, 1);
    const held = chord.find((n) => n.type === 'hold')!;
    assert.ok(held.length > bar[1].t - bar[0].t, 'still held under the melody');
    assert.notEqual(bar[1].list[0].lane, held.lane);
  }
});
