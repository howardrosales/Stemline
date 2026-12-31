/** Structure, second-opinion and chord-stream rules (`charter/handRules.ts`). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';
import { thinDrumStrikes } from './charter/drumPlayability';
import { applyTranscription } from './charter/drumTranscription';
import type { DrumHit } from './charter/drums';
import { CALM_RUN, calmLines, easeChordStreams, hasSecondOpinion, opinionAt } from './charter/handRules';
import type { ChartNote, SongSection } from './types';

const BEAT = 0.5;
const lines = Array.from({ length: 32 * 4 }, (_, i) => (i * BEAT) / 4);
const downbeats = Array.from({ length: 8 }, (_, i) => i * 4 * BEAT);
const section = (label: SongSection['label'], fromBar: number, toBar: number): SongSection => ({
  label, start: fromBar * 4 * BEAT, end: toBar * 4 * BEAT,
});

test('a verse is calm until the bar that leads into the chorus', () => {
  const calm = calmLines([section('verse', 0, 4), section('chorus', 4, 8)], lines, downbeats, BEAT)!;
  assert.ok(calm.slice(0, 3 * 16).every(Boolean));
  assert.ok(!calm.slice(3 * 16).some(Boolean), 'the fill bar and the chorus keep the full allowance');
});

test('the last section has nothing to lead into, and downbeatStart wins over start', () => {
  const outro = { ...section('outro', 4, 8), start: 4 * 4 * BEAT + 0.4, downbeatStart: 4 * 4 * BEAT };
  const calm = calmLines([section('chorus', 0, 4), outro], lines, downbeats, BEAT)!;
  assert.equal(calm.indexOf(true), 4 * 16);
  assert.ok(calm.slice(4 * 16).every(Boolean));
});

test('structure without contrast changes nothing', () => {
  assert.equal(calmLines(undefined, lines, downbeats, BEAT), undefined);
  assert.equal(calmLines([], lines, downbeats, BEAT), undefined);
  assert.equal(calmLines([section('verse', 0, 8)], lines, downbeats, BEAT), undefined);
  assert.equal(calmLines([section('chorus', 0, 8)], lines, downbeats, BEAT), undefined);
  assert.equal(calmLines([section('verse', 0, 4), section('bridge', 4, 8)], lines, downbeats, BEAT), undefined);
});

test('a calm drum run stays short, a chorus run does not', () => {
  // Alternating thumbs, 150 ms apart.
  const run = (calm: boolean) =>
    thinDrumStrikes(Array.from({ length: 5 }, (_, i) => ({ t: i * 0.15, lanes: [i % 2 ? 2 : 0], weight: 5 - i, calm })));
  assert.equal(run(false).length, 5);
  assert.ok(run(true).length < 5);
  assert.ok(run(true).length >= CALM_RUN);
});

test('agree only counts when a second model really ran', () => {
  const notes = (agree: Array<number | undefined>): SourceEvent[] => agree.map((a, i) => ({ onset: i, agree: a }));
  assert.equal(hasSecondOpinion(notes(Array(40).fill(1))), false, 'all 1 = nobody checked');
  assert.equal(hasSecondOpinion(notes(Array(40).fill(undefined))), false, 'older analysis.json');
  assert.equal(hasSecondOpinion(notes([...Array(30).fill(2), ...Array(10).fill(1)])), true);
  assert.equal(opinionAt(notes([1, 2]), 0), 'doubtful');
  assert.equal(opinionAt(notes([1, 2]), 1), 'confirmed');
  assert.equal(opinionAt(notes([1, 2]), 9), undefined);
});

test('a fast chord stream keeps its beats and accents as chords', () => {
  const stream = (gap: number) => {
    const hits = Array.from({ length: 8 }, (_, k) => ({ i: k * 2, t: k * gap, chord: true, accent: k === 5 }));
    easeChordStreams(hits);
    return hits.map((h) => (h.chord ? 'C' : 's')).join('');
  };
  assert.equal(stream(0.22), 'CsCsCCCs');
  assert.equal(stream(0.3), 'CCCCCCCC');
});

/* ------------------------------ whole charter ------------------------------ */

/** Picked strings at 126 BPM: one stroke list, rendered and transcribed. */
function guitar(
  bars: number,
  bar: Array<[number, number[], number?]>,
  sections?: SongSection['label'][],
  stem: 'guitar' | 'bass' = 'guitar',
) {
  const bpm = 126;
  const six = 15 / bpm;
  const strokes = Array.from({ length: bars }, (_, k) =>
    bar.map(([at, pitches, len = 1]) => ({ t: 1 + (k * 16 + at) * six, len: len * six * 0.95, pitches })),
  ).flat();
  const duration = 2 + bars * 16 * six;
  const pcm = new Float32Array(Math.round(duration * SR));
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const { t, len, pitches } of strokes) {
    for (const pitch of pitches) {
      const hz = 440 * 2 ** ((pitch - 69) / 12);
      const start = Math.round(t * SR);
      const n = Math.round(len * SR);
      for (let i = 0; i < n && start + i < pcm.length; i++) {
        const edge = Math.min(1, i / (0.003 * SR), (n - i) / (0.01 * SR));
        let v = i < 200 ? noise() * 0.8 : 0;
        for (let h = 1; h <= 6; h++) v += Math.sin((2 * Math.PI * hz * h * i) / SR) / h;
        pcm[start + i] += (0.18 * edge * Math.exp(-i / SR / 1.5) * v) / Math.sqrt(pitches.length);
      }
    }
  }
  const events: SourceEvent[] = strokes.flatMap((s) =>
    s.pitches.map((pitch) => ({ onset: s.t, offset: s.t + s.len, pitch, velocity: 80 })),
  );
  // Sections of equal length.
  const span = (bars * 16 * six) / (sections?.length ?? 1);
  const chart = (lanes: 4 | 5 = 4): ChartNote[][] => {
    const notes = chartSongFromAudio({
      pcm: { [stem]: pcm },
      events: { [stem]: events },
      sections: sections?.map((label, i) => ({ label, start: 1 + i * span, end: 1 + (i + 1) * span })),
      bpm,
      beats: Array.from({ length: bars * 4 + 1 }, (_, i) => 1 + i * 4 * six),
      downbeats: Array.from({ length: bars }, (_, i) => 1 + i * 16 * six),
      duration,
      laneCount: lanes,
    }).stems[stem]!;
    const out: ChartNote[][] = Array.from({ length: bars }, () => []);
    for (const n of notes) out[Math.floor((n.spotTime - 1 + six / 2) / (16 * six))]?.push(n);
    return out;
  };
  return { chart, events };
}

const run = [0, 1, 2, 3, 4, 8, 10, 12, 14].map((at, i) => [at, [64 + (i % 3) * 2]] as [number, number[]]);

test('the same riff is charted lighter in the verse than in the chorus, evenly', () => {
  const out = guitar(8, run, ['verse', 'chorus']).chart();
  const sizes = out.map((b) => b.length);
  assert.deepEqual(sizes.slice(4), [9, 9, 9, 9], 'the chorus is untouched');
  assert.deepEqual(sizes.slice(0, 3), [8, 8, 8], 'every calm repeat loses the same note');
  assert.equal(sizes[3], 9, 'the bar into the chorus keeps its run');
});

test('chugged chords take both thumbs on the beat only, on 4 and 5 lanes', () => {
  const chug = [0, 2, 4, 6, 8, 10, 12, 14].map((at) => [at, [52, 59], 2] as [number, number[], number]);
  for (const lanes of [4, 5] as const) {
    for (const bar of guitar(4, chug).chart(lanes).slice(1)) {
      const counts = new Map<number, number[]>();
      for (const n of bar) counts.set(n.spotTime, [...(counts.get(n.spotTime) ?? []), n.lane]);
      const rows = [...counts.values()];
      assert.deepEqual(rows.map((r) => r.length), [2, 1, 2, 1, 2, 1, 2, 1]);
      assert.equal(rows[1][0], Math.min(...rows[0]), 'the chug sits on the chord’s lower lane');
    }
  }
});

test('a doubtful off-16th with no attack is left out, a confirmed one is kept', () => {
  const six = 15 / 126;
  const count = (agree: number) => {
    const song = guitar(8, [[0, [40], 4], [4, [43], 2], [8, [45], 4], [12, [43], 8]], undefined, 'bass');
    for (const e of song.events) e.agree = 2;
    // A new pitch written over a ringing note, with nothing newly played.
    const at = 1 + (16 * 2 + 15) * six;
    song.events.push({ onset: at, offset: at + six, pitch: 47, velocity: 80, agree });
    song.events.sort((a, b) => a.onset - b.onset);
    return song.chart().flat().length;
  };
  assert.equal(count(1), count(2) - 1);
});

test('a kick only one drum model heard, with no attack, is left off the off-16ths', () => {
  const kicks = (agree: number) => {
    const hits: DrumHit[] = Array.from({ length: 64 }, (_, i) => ({
      i, t: (i * BEAT) / 4, on: i % 4 === 0, level: 1, kinds: new Set(), attack: i % 4 === 0,
      said: new Set(), ghosts: new Set(), strength: 0, trusted: false,
    }));
    const events: SourceEvent[] = Array.from({ length: 16 }, (_, k) => ({
      onset: (k * BEAT), class: 36, velocity: 90, agree: 2,
    }));
    events.push({ onset: (7 * BEAT) / 4, class: 36, velocity: 90, agree });
    events.sort((a, b) => a.onset - b.onset);
    applyTranscription(hits, events, 0, BEAT, () => true);
    return hits[7].kinds.has('kick');
  };
  assert.equal(kicks(1), false);
  assert.equal(kicks(2), true);
});
