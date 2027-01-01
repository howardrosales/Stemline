/** Hand-charting rules for piano (`charter/piano.ts`), on small synthesized stems. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chartSongFromAudio } from './charter';
import type { SourceEvent } from './charter/common';
import { SR } from './charter/dsp';
import { CHART_REVISION } from './charter/charterVersion';
import { PIANO_LIMITS, isFullHit, melodyNote, pianoHarmony, pianoHold, pianoRolls, pianoStrikes, pianoStrokes } from './charter/piano';
import type { Slot } from './charter/pitched';
import { getEffectiveLane } from './engine';
import { laneView } from './laneLayout';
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
    stems: { drums: [], bass: [], guitar: [], piano: notes },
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

/** A 100 BPM song whose audio is supplied separately from its keys. */
function chartStem(events: SourceEvent[], pcm: Float32Array, laneCount: LaneCount = 5) {
  const beat = 0.6;
  const duration = pcm.length / SR;
  const result = chartSongFromAudio({
    pcm: { piano: pcm },
    events: { piano: events },
    bpm: 100,
    beats: Array.from({ length: BARS * 4 + 2 }, (_, i) => START + i * beat),
    downbeats: Array.from({ length: BARS }, (_, i) => START + i * 4 * beat),
    duration,
    laneCount,
  });
  return result.stems.piano!;
}

test('a soft, pedalled attack the transcription heard is still a note', () => {
  // Sustained level with no attacks at all: only the keys say what was played.
  const duration = START + BARS * 2.4 + 1;
  const pcm = new Float32Array(Math.ceil(duration * SR));
  for (let k = Math.round(START * SR); k < pcm.length; k++) {
    pcm[k] = 0.2 * Math.sin((2 * Math.PI * 262 * k) / SR);
  }
  const events: SourceEvent[] = Array.from({ length: BARS * 8 }, (_, i) => ({
    onset: START + i * 0.3, offset: START + i * 0.3 + 0.25, pitch: 60 + [0, 4, 7, 4][i % 4], velocity: 70,
  }));
  assert.equal(touches(chartStem(events, pcm)).length, events.length);
});

test('a peak no key explains (bleed) is not a note', () => {
  const beat = 0.6;
  const duration = START + BARS * 4 * beat + 1;
  const pcm = new Float32Array(Math.ceil(duration * SR));
  const click = (t: number) => {
    for (let k = 0; k < 0.08 * SR; k++) {
      pcm[Math.round(t * SR) + k] += 0.3 * Math.exp(-k / SR / 0.03) * Math.sin((2 * Math.PI * 500 * k) / SR);
    }
  };
  // Clicks on every 8th; keys only on the beats.
  for (let i = 0; i < BARS * 8; i++) click(START + (i * beat) / 2);
  const events: SourceEvent[] = Array.from({ length: BARS * 4 }, (_, i) => ({
    onset: START + i * beat, offset: START + i * beat + 0.4, pitch: 64, velocity: 80,
  }));
  assert.equal(touches(chartStem(events, pcm)).length, events.length);
});

test('a struck chord stays a chord when only half the repeats have it', () => {
  const triad = (b: number) => [60, 64, 67].map((p) => ({ b, len: 0.9, p }));
  const part = (i: number) => [0, 1, 2, 3].flatMap((b) => (i % 2 && b === 1 ? [{ b, len: 0.9, p: 67 }] : triad(b)));
  const list = touches(play(100, part, 5).notes);
  assert.equal(list.length, BARS * 4);
  for (const x of list) {
    const n = Math.round((x.t - START) / 0.6);
    const single = Math.floor(n / 4) % 2 === 1 && n % 4 === 1;
    assert.equal(x.lanes.length, single ? 1 : 2, `beat ${n}`);
  }
});

test('8th chords are charted as struck, the same way every bar', () => {
  const comp = () => [0, 1, 2, 3, 4, 5, 6, 7].flatMap((k) => [60, 64, 67].map((p) => ({ b: k / 2, len: 0.45, p })));
  const { notes, beat } = play(100, comp, 4);
  assert.equal(new Set(bars(notes, beat)).size, 1, bars(notes, beat).join(' | '));
  assert.equal(touches(notes).length, BARS * 8);
  for (const x of touches(notes)) assert.equal(x.lanes.length, 2);
});

test('16th chord chugs keep the chord on the beat and thin the rest alike', () => {
  const chug = () => Array.from({ length: 16 }, (_, k) => [60, 64, 67].map((p) => ({ b: k / 4, len: 0.2, p }))).flat();
  const { notes, beat } = play(100, chug, 4);
  assert.equal(new Set(bars(notes, beat)).size, 1, bars(notes, beat).join(' | '));
  for (const x of touches(notes)) {
    if (x.lanes.length === 2) assert.equal(Math.round((x.t - START) / (beat / 4)) % 4, 0);
  }
});

for (const lanes of [4, 5] as const) {
  test(`quarter-note piano chords are taps, not back-to-back sustains, on ${lanes} lanes`, () => {
    const quarters = () => [0, 1, 2, 3].flatMap((b) => [48, 60, 64, 67].map((p) => ({ b, len: 0.9, p })));
    const { notes } = play(100, quarters, lanes);
    assert.ok(touches(notes).length >= BARS * 4);
    assert.equal(notes.filter((n) => n.type === 'hold').length, 0);
  });

  test(`held piano chords are sustained and let go in time on ${lanes} lanes`, () => {
    const halves = () => [0, 2].flatMap((b) => [48, 64, 67].map((p) => ({ b, len: 1.9, p })));
    const { notes, beat } = play(90, halves, lanes);
    const list = [...notes].sort((a, b) => a.spotTime - b.spotTime);
    const holds = list.filter((n) => n.type === 'hold');
    assert.ok(holds.length >= BARS * 3, `${holds.length} holds`);
    for (const n of holds) {
      const next = list.find((m) => m.spotTime > n.spotTime + 0.01);
      // Half a beat to get both thumbs back, less the few ms a note may move.
      if (next) assert.ok(next.spotTime - (n.spotTime + n.length) >= beat * 0.45, `release before ${next.spotTime}`);
    }
  });
}

test('a released key is a tap even while another hand keeps the stem ringing', () => {
  const part = () => [{ b: 0, len: 3.8, p: 36 }, { b: 0, len: 0.2, p: 72 }, { b: 2, len: 0.2, p: 76 }];
  const { notes, beat } = play(90, part, 5);
  assert.ok(notes.length >= BARS * 2);
  // Only the bass key is still down: it is the one hold, and the released keys are taps.
  const holds = notes.filter((n) => n.type === 'hold');
  assert.equal(holds.length, BARS);
  assert.ok(holds.every((n) => n.lane === 0 && Math.round((n.spotTime - START) / beat) % 4 === 0));
});

test('piano sustain length needs a held key, room to let go and a ringing stem', () => {
  assert.equal(pianoHold(0.9, 3, 4, 1, false), 0, 'a quarter is a tap');
  assert.equal(pianoHold(2, 3, 4, 1, false), 2, 'no longer than the key');
  assert.equal(pianoHold(3, 1.5, 4, 1, false), 1.5, 'no longer than it is heard');
  assert.equal(pianoHold(3, 3, 2, 1, false), 1.75);
  assert.equal(pianoHold(3, 3, 2, 1, true), 1.5, 'a chord lets go earlier');
  assert.equal(pianoHold(3, 3, 1, 1, true), 0, 'too short to be worth holding');
});

test('a chord with its bass note doubled on top is read by the top key', () => {
  assert.equal(melodyNote([57, 60, 64, 69]), 69);
  assert.equal(melodyNote([57, 60, 64, 69], false), 64, 'older charts keep their reading');
  assert.equal(melodyNote([60, 72]), 60, 'a bare octave is one note');
});

test('a soft attack both models heard still counts as confirmed', () => {
  // No audio peak anywhere: the keys switch the notes on.
  const slots: Slot[] = [0, 1].map((i) => ({
    i, t: 1 + i * 0.5, strength: 0, level: 1, on: false, chord: false, root: -1, heard: false,
  }));
  pianoStrikes(slots, [
    { onset: 1, offset: 1.4, pitch: 60, velocity: 80, agree: 2 },
    { onset: 1.5, offset: 1.9, pitch: 62, velocity: 80, agree: 1 },
  ], 0.5, 0.25);
  assert.deepEqual(slots.map((s) => [s.on, s.confirmed]), [[true, true], [true, false]]);
});

test('harder tiers still build on both older and new piano charts', () => {
  const beat = 0.6;
  // A C E A on every beat, with the 8th between them free for a harder tier.
  const events: SourceEvent[] = Array.from({ length: BARS * 8 }, (_, i) => START + (i * beat) / 2).flatMap(
    (onset) => [57, 60, 64, 69].map((pitch) => ({ onset, offset: onset + 0.2, pitch, velocity: 80 })),
  );
  const notes: ChartNote[] = Array.from({ length: BARS * 4 }, (_, i) => ({
    id: `s${i}`, stem: 'piano', spotTime: START + i * beat, lane: 3, type: 'tap', length: 0,
  }));
  for (const chartRevision of [20, 21]) {
    const song = {
      id: `voicing${chartRevision}`, title: 't', artist: 'a', bpm: 100, duration: START + BARS * 4 * beat + 1,
      sections: [], nativeLaneCount: 5, chartRevision,
      beats: Array.from({ length: BARS * 4 + 1 }, (_, i) => START + i * beat),
      downbeats: Array.from({ length: BARS }, (_, i) => START + i * 4 * beat),
      stems: { drums: [], bass: [], guitar: [], piano: notes },
    } as HighwaySong;
    const encore = arrangements(song, () => ({ piano: events })).songs[2];
    assert.ok(encore, `there is a harder tier at revision ${chartRevision}`);
    assert.ok(notes.every((n) => encore.stems.piano.some((m) => m.id === n.id)));
  }
});

/* ------------------------ one hand holds, one plays ------------------------ */

/** Held bass under a moving right hand, or a held melody over a moving left hand. */
const heldBass = () => [{ b: 0, len: 4, p: 41 }, ...[69, 72, 74, 72].map((p, b) => ({ b, len: 0.9, p }))];
const heldMelody = () => [
  { b: 0, len: 4, p: 76 },
  ...[48, 55, 60, 55, 48, 55, 60, 55].map((p, k) => ({ b: k / 2, len: 0.45, p })),
];

/** Every note struck while another is held, with the sustain it is under. */
function underHolds(notes: readonly ChartNote[]) {
  return notes.filter((n) => n.type === 'hold').flatMap((h) =>
    notes
      .filter((n) => n !== h && n.spotTime >= h.spotTime - 0.005 && n.spotTime < h.spotTime + h.length - 0.005)
      .map((tap) => ({ hold: h, tap })));
}

function asSong(notes: ChartNote[], laneCount: LaneCount, bpm: number, duration: number): HighwaySong {
  const beat = 60 / bpm;
  return {
    id: 'piano-under', title: 't', artist: 'a', bpm, duration, sections: [], nativeLaneCount: laneCount,
    beats: Array.from({ length: BARS * 4 + 1 }, (_, i) => START + i * beat),
    downbeats: Array.from({ length: BARS }, (_, i) => START + i * 4 * beat),
    stems: { drums: [], bass: [], guitar: [], piano: notes },
    chartRevision: CHART_REVISION,
  } as HighwaySong;
}

for (const lanes of [4, 5] as const) {
  for (const [name, part, edge] of [['bass', heldBass, 0], ['melody', heldMelody, lanes - 1]] as const) {
    test(`a held ${name} stays held while the other thumb plays, on ${lanes} lanes and in the other view`, () => {
      const { notes, duration } = play(90, part, lanes);
      const pairs = underHolds(notes);
      assert.ok(pairs.length >= BARS * 2, `${pairs.length} taps under holds`);
      assert.ok(pairs.every((p) => p.hold.lane === edge), 'the held key takes the outer lane on its side');

      const other: LaneCount = lanes === 4 ? 5 : 4;
      const song = asSong(notes, lanes, 90, duration);
      for (const [view, shown] of [[song, lanes], [laneView(song, other), other]] as const) {
        const seen = underHolds(view.stems.piano);
        assert.equal(seen.length, pairs.length, `${shown} lanes keep every hold`);
        for (const { hold, tap } of seen) {
          assert.equal(tap.type, 'tap', 'never two sustains');
          const half = (lane: number) => Math.sign(lane - (shown - 1) / 2);
          assert.ok(half(tap.lane) !== half(hold.lane), `${shown} lanes: tap ${tap.lane} under hold ${hold.lane}`);
        }
      }
    });
  }
}

test('no sustain over notes the free thumb cannot play', () => {
  // Too fast (16ths), and too close to the held key to be another hand.
  const fast = () => [{ b: 0, len: 4, p: 41 }, ...SCALE.map((p, i) => ({ b: i / 4, len: 0.22, p }))];
  const close = () => [{ b: 0, len: 4, p: 60 }, ...[62, 64, 62, 64].map((p, b) => ({ b, len: 0.9, p }))];
  for (const part of [fast, close]) assert.equal(underHolds(play(100, part, 5).notes).length, 0);
});

test('chords struck over a held bass are tapped with one thumb', () => {
  const stabs = () => [
    { b: 0, len: 4, p: 36 },
    ...[1, 2, 3].flatMap((b) => [64, 67, 72].map((p) => ({ b, len: 0.9, p }))),
  ];
  const { notes } = play(90, stabs, 5);
  const taps = underHolds(notes);
  assert.ok(taps.length >= BARS * 3, `${taps.length} taps`);
  assert.equal(new Set(taps.map((p) => p.tap.spotTime)).size, taps.length, 'one note per strike');
});

test('a repeated bar is sustained the same way when key releases wobble', () => {
  const wobble = (i: number) => [
    { b: 0, len: [1.75, 1.1, 1.9, 1.3][i % 4], p: 64 },
    { b: 2, len: [1.6, 2, 1.15, 1.8][i % 4], p: 67 },
  ];
  const { notes, beat } = play(100, wobble, 5);
  assert.equal(notes.filter((n) => n.type === 'hold').length, BARS * 2);
  // Sustains end on a 16th.
  for (const n of notes) assert.ok(Math.abs((n.length / beat) * 4 - Math.round((n.length / beat) * 4)) < 0.3, `${n.length / beat}`);
});

test('a whole-note chord is held as long as its keys, not until it has faded a little', () => {
  const pads = () => [48, 60, 64, 67].map((p) => ({ b: 0, len: 3.8, p }));
  const { notes, beat } = play(70, pads, 5);
  assert.ok(notes.length >= BARS * 2);
  assert.ok(notes.every((n) => n.type === 'hold' && n.length > 3 * beat), `${notes[0].length / beat} beats`);
});

test('chords under a high melody still change lanes with the harmony', () => {
  const part = (i: number) => [
    ...[[48, 52, 55], [50, 53, 57], [52, 55, 59], [53, 57, 60]][i % 4].map((p) => ({ b: 0, len: 0.9, p })),
    ...[76, 79, 81, 84, 83, 79].map((p, k) => ({ b: 1 + k / 2, len: 0.45, p })),
  ];
  const chords = touches(play(100, part, 5).notes).filter((x) => x.lanes.length === 2);
  assert.ok(new Set(chords.map((c) => c.lanes.join())).size >= 2, chords.map((c) => c.lanes.join()).join(' '));
});

test('harder tiers leave Standard sustains as long as they were', () => {
  const { notes, events, duration } = play(90, heldBass, 5);
  const { songs } = arrangements(asSong(notes, 5, 90, duration), () => ({ piano: events }));
  for (const tier of [songs[2], songs[3]].flatMap((s) => (s ? [s] : []))) {
    for (const n of notes) assert.equal(tier.stems.piano.find((m) => m.id === n.id)?.length, n.length, n.id);
  }
});

test('keys with no release times leave the sustains to the audio', () => {
  const duration = START + BARS * 2.4 + 1;
  const pcm = new Float32Array(Math.ceil(duration * SR));
  const events: SourceEvent[] = Array.from({ length: BARS * 2 }, (_, i) => ({ onset: START + i * 1.2, pitch: 64 }));
  for (const e of events) {
    for (let k = 0; k < 1.1 * SR; k++) pcm[Math.round(e.onset * SR) + k] += 0.3 * Math.sin((2 * Math.PI * 330 * k) / SR);
  }
  assert.ok(chartStem(events, pcm).some((n) => n.type === 'hold'));
});

for (const lanes of [4, 5] as const) {
  test(`a rolled chord is one two-thumb hit at the start of the roll on ${lanes} lanes`, () => {
    // 35 ms a key, every key held: one chord, not a bass note and a late one.
    const beat = 0.75;
    const rolled = () => [0, 2].flatMap((b) => [48, 60, 64, 67].map((p, k) => ({ b: b + (k * 0.035) / beat, len: 1.7, p })));
    const list = touches(play(80, rolled, lanes).notes);
    assert.equal(list.length, BARS * 2);
    for (const x of list) {
      assert.equal(x.lanes.length, 2, `lanes ${x.lanes}`);
      const into = ((x.t - START) / beat) % 2;
      assert.ok(Math.min(into, 2 - into) * beat < 0.035, `at ${x.t}`);
    }
  });

  test(`loosely played keys are all charted, on the key, on ${lanes} lanes`, () => {
    // Up to 65 ms either side of the beat at 70 BPM: rubato, not a grid.
    const beat = 60 / 70;
    const push = [0, 0.065, -0.06, 0.02, 0.07, -0.065, 0.01, -0.02];
    const loose = () => [72, 74, 76, 79, 77, 76, 74, 72].map((p, k) => ({ b: k / 2 + (k ? push[k] / beat : 0), len: 0.35, p }));
    const { notes, events } = play(70, loose, lanes);
    const list = touches(notes);
    assert.equal(list.length, events.length);
    for (const x of list) {
      const off = Math.min(...events.map((e) => Math.abs(e.onset - x.t)));
      assert.ok(off <= 0.035, `${Math.round(off * 1000)} ms from its key`);
    }
  });
}

test('a rolled chord needs keys that stay down: a fast run is not one', () => {
  const key = (k: number, up: number): SourceEvent => ({ onset: 1 + k * 0.04, offset: 1 + k * 0.04 + up, pitch: 60 + k * 4 });
  assert.equal(pianoRolls([0, 1, 2].map((k) => key(k, 1))).length, 1);
  assert.equal(pianoRolls([0, 1, 2].map((k) => key(k, 0.045))).length, 3);
});

test('a phrase repeated with its top note an octave up is played higher', () => {
  const part = (i: number) =>
    [72, 76, 79, 76].map((p, k) => ({ b: k, len: 0.5, p: k === 0 && i % 4 === 3 ? 84 : p }));
  const { notes, beat } = play(100, part, 5);
  const firstLane = (bar: number) => touches(notes).find((x) => x.t >= START + bar * 4 * beat - 0.06)!.lanes[0];
  assert.ok(firstLane(3) > firstLane(2), `${firstLane(3)} vs ${firstLane(2)}`);
});

test('a copied sustain is never held past its own key', () => {
  // Three bars in four hold a long note; the fourth lets go after one beat.
  const part = (i: number) => [{ b: 0, len: i % 4 === 3 ? 1 : 3.5, p: 64 }];
  const { notes, events, beat } = play(90, part, 5);
  for (const n of notes) {
    const key = events.reduce((a, e) => (Math.abs(e.onset - n.spotTime) < Math.abs(a.onset - n.spotTime) ? e : a));
    assert.ok(n.spotTime + n.length <= key.offset! + beat / 4 + 0.02, `held past the key at ${n.spotTime}`);
  }
});

test('triplet chords are not mistaken for 16ths', () => {
  const doowop = () => Array.from({ length: 12 }, (_, k) => [72, 76, 79].map((p) => ({ b: k / 3, len: 0.3, p }))).flat();
  const list = touches(play(72, doowop, 4).notes);
  assert.equal(list.length, BARS * 12);
  assert.ok(list.every((x) => x.lanes.length === 2));
});

test('a 16th arpeggio keeps every note and never stacks two keys on one lane', () => {
  const pitches = [60, 64, 67, 72, 76, 79, 84, 79, 76, 72, 67, 64, 60, 64, 67, 72];
  const list = touches(play(110, () => pitches.map((p, k) => ({ b: k / 4, len: 0.22, p })), 4).notes);
  assert.equal(list.length, BARS * 16);
  for (let i = 1; i < list.length; i++) {
    if (pitches[i % 16] !== pitches[(i - 1) % 16]) assert.notEqual(list[i].lanes[0], list[i - 1].lanes[0], `note ${i}`);
  }
});

test('a downbeat chord survives a 16th pickup', () => {
  const part = () => [
    ...[60, 64, 67].map((p) => ({ b: 0, len: 0.9, p })),
    { b: 2, len: 0.4, p: 72 },
    { b: 3.75, len: 0.2, p: 74 },
  ];
  const { notes, beat } = play(100, part, 4);
  const downbeats = touches(notes).filter((x) => Math.round((x.t - START) / (beat / 4)) % 16 === 0);
  assert.equal(downbeats.length, BARS);
  assert.ok(downbeats.every((x) => x.lanes.length === 2));
});

test('a full two-hand hit takes the widest shape', () => {
  assert.ok(isFullHit([36, 48, 64, 67, 72]));
  assert.ok(isFullHit([36, 60, 64, 67]));
  assert.ok(!isFullHit([60, 64, 67, 72]), 'one hand can reach this');
  const part = () => [0, 2].flatMap((b) => [36, 48, 64, 67, 72].map((p) => ({ b, len: 0.9, p })));
  for (const x of touches(play(100, part, 4).notes)) assert.deepEqual(x.lanes, [0, 3]);
});

test('a melody note struck with a held bass is tapped, not lost', () => {
  const part = () => [
    { b: 0, len: 3.8, p: 36 }, { b: 0, len: 0.4, p: 60 },
    ...[1, 2, 3].map((b) => ({ b, len: 0.4, p: 64 + b })),
  ];
  const { notes, beat } = play(90, part, 4);
  const first = notes.filter((n) => Math.round((n.spotTime - START) / beat) % 4 === 0);
  assert.equal(first.length, BARS * 2);
  assert.equal(first.filter((n) => n.type === 'hold').length, BARS);
});

test('one hand holds and the other taps, even with nothing else to play', () => {
  const part = () => [{ b: 0, len: 3.5, p: 36 }, { b: 0, len: 0.3, p: 72 }];
  const { notes } = play(90, part, 4);
  assert.equal(notes.length, BARS * 2);
  assert.equal(notes.filter((n) => n.type === 'hold' && n.lane === 0).length, BARS);
  assert.equal(notes.filter((n) => n.type === 'tap' && n.lane >= 2).length, BARS);
});

test('lanes follow the keys through chords and single notes alike', () => {
  const part = () => [
    ...[48, 52, 55].map((p) => ({ b: 0, len: 0.9, p })),
    { b: 1, len: 0.4, p: 72 }, { b: 2, len: 0.4, p: 48 }, { b: 3, len: 0.4, p: 76 },
  ];
  const list = touches(play(100, part, 4).notes);
  for (let i = 0; i + 1 < list.length; i += 4) {
    const top = (k: number) => list[i + k].lanes[list[i + k].lanes.length - 1];
    assert.ok(top(1) > top(0) && top(2) < top(1) && top(3) > top(2), `${[0, 1, 2, 3].map(top)}`);
  }
});
