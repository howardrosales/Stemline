import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AnalysisJson,
  buildChartFromAnalysis,
  getStructureMultiplier,
  mapDrumClassToLane,
  mapPitchToLane,
} from './charting';
import { countIndependentGroupsAtTime, getAvailableStems, getEffectiveLane } from './engine';
import { SPATIAL_STEM_ORDER } from './types';
import type { ChartNote } from './types';
import { enforceActiveTouchBudget } from './charter/analysis/touchBudget';

function makeRealStyleAnalysis(): AnalysisJson {
  // Mirrors real StateOfMind_Full_Preview.mp3 Kaggle output shape (142.86 BPM, pickup hits before beat 0)
  return {
    version: 2,
    duration: 12.0,
    bpm: 142.86,
    beats: [0.24, 0.64, 1.08, 1.48, 1.92, 2.32, 2.74, 3.16, 3.56, 3.98, 4.42, 4.82, 5.24, 5.66, 6.08, 6.48],
    downbeats: [1.48, 3.16, 4.82, 6.48],
    sections: [],
    events: {
      drums: [
        { onset: 0.0091, class: 45, velocity: 100 },
        { onset: 0.0705, class: 45, velocity: 90 },
        { onset: 0.24, class: 36, velocity: 110 },
        { onset: 0.245, class: 36, velocity: 80 }, // duplicate kick within 35ms
        { onset: 0.64, class: 38, velocity: 95 },
        { onset: 1.48, class: 36, velocity: 120 },
        { onset: 1.48, class: 38, velocity: 105 },
        { onset: 1.48, class: 42, velocity: 90 }, // 3 simultaneous drum hits -> must group <= 2 touches
        { onset: 1.92, class: 42, velocity: 70 },
        { onset: 2.32, class: 49, velocity: 100 },
      ],
      bass: [
        { onset: 1.48, offset: 1.58, pitch: 40, velocity: 80 }, // 100ms -> tap
        { onset: 1.92, offset: 2.72, pitch: 43, velocity: 80 }, // 800ms -> hold
        { onset: 3.16, offset: 8.5, pitch: 38, velocity: 80 },  // capped at holdMaxSec
      ],
      guitar: [
        { onset: 1.504, offset: 1.536, pitch: 48, velocity: 98 },
        { onset: 1.504, offset: 2.08, pitch: 55, velocity: 101 },
        { onset: 1.92, offset: 2.18, pitch: 64, velocity: 90 },
        { onset: 2.32, offset: 2.40, pitch: 67, velocity: 85 },
      ],
      piano: [],
    },
    stemsReady: true,
    modelsRun: ['bs-roformer-sw-6stem', 'beat-this-final0', 'harmonica-x-large', 'adt-str-tau-0.8'],
  };
}

test('buildChartFromAnalysis keeps only populated stems and never makes drums hold', () => {
  const song = buildChartFromAnalysis(makeRealStyleAnalysis(), {
    id: 'som-test',
    title: 'State Of Mind',
  });
  assert.deepEqual(getAvailableStems(song), ['drums', 'bass', 'guitar']);
  assert.ok(song.stems.drums.length > 0);
  for (const n of song.stems.drums) {
    assert.equal(n.type, 'tap');
    assert.equal(n.length, 0);
  }
});

test('pitched stems snap both onsets and hold offsets onto beats, offbeats, and downbeats', () => {
  const song = buildChartFromAnalysis(makeRealStyleAnalysis(), {
    config: { holdMinMs: 220, holdMaxSec: 2.4 },
  });
  const bass = song.stems.bass;
  assert.equal(bass.length, 3);
  assert.equal(bass[0].type, 'tap');
  assert.equal(bass[1].type, 'hold');
  // Raw onset 1.92 -> raw offset 2.72 snaps cleanly onto beat 2.74 (length = 0.82)
  assert.equal(bass[1].spotTime, 1.92);
  assert.equal(bass[1].length, 0.82);
  assert.equal(bass[2].type, 'hold');
  // Clamped within holdMaxSec=2.4 and snapped to beat grid spot 5.555 (len = 2.395)
  assert.ok(bass[2].length <= 2.4);
  assert.equal(bass[2].length, 2.395);
});

test('dedupe collapses duplicate same-class hits within 35ms while preserving chords', () => {
  const song = buildChartFromAnalysis(makeRealStyleAnalysis(), {
    config: { dedupeMs: 35, maxEventsPerBeat: 4, maxEventsPerGroup: 12 },
  });
  // At 0.24s, only one kick survives
  const kicksAtStart = song.stems.drums.filter((n) => Math.abs(n.spotTime - 0.24) < 0.02);
  assert.equal(kicksAtStart.length, 1);

  // At 1.48s, guitar has two distinct pitches -> both survive as ungrouped pair
  const gChord = song.stems.guitar.filter((n) => Math.abs(n.spotTime - 1.48) < 0.02);
  assert.equal(gChord.length, 2);
  assert.equal(gChord[0].chordId, undefined);
  assert.equal(gChord[1].chordId, undefined);
  assert.notEqual(gChord[0].lane, gChord[1].lane);
});

test('silence section removes notes and intro/bridge/outro reduce density without chorus raising', () => {
  const analysis = makeRealStyleAnalysis();
  analysis.sections = [
    { start: 0, end: 1.0, label: 'silence' },
    { start: 1.0, end: 4.0, label: 'intro' },
    { start: 4.0, end: 8.0, label: 'chorus' },
  ];
  assert.equal(getStructureMultiplier(analysis.sections, 0.5, 0.72), 0);
  assert.equal(getStructureMultiplier(analysis.sections, 2.0, 0.72), 0.72);
  assert.equal(getStructureMultiplier(analysis.sections, 5.0, 0.72), 1.0);

  const song = buildChartFromAnalysis(analysis);
  const inSilence = song.stems.drums.filter((n) => n.spotTime < 1.0);
  assert.equal(inSilence.length, 0);
});

test('global pitch scale and drum class map order left-to-right across 4 lanes', () => {
  assert.ok(mapPitchToLane(36, 36, 76, 4) < mapPitchToLane(76, 36, 76, 4));
  assert.equal(mapDrumClassToLane(36, 4), 0); // kick leftmost
  assert.equal(mapDrumClassToLane(42, 4), 3); // hi-hat rightmost
  assert.equal(mapDrumClassToLane(49, 4), 3); // crash rightmost
});

test('charted stems obey <= 2 independent touch groups and no simultaneous lane collisions', () => {
  const song = buildChartFromAnalysis(makeRealStyleAnalysis(), {
    config: { maxEventsPerBeat: 4, maxEventsPerGroup: 12 },
  });
  for (const stem of SPATIAL_STEM_ORDER) {
    const notes = song.stems[stem];
    for (const n of notes) {
      assert.ok(n.lane >= 0 && n.lane < 4);
      const groups = countIndependentGroupsAtTime(notes, n.spotTime);
      assert.ok(groups <= 2, `${stem} at ${n.spotTime} has ${groups} independent groups`);
      const sameTime = notes.filter((m) => Math.abs(m.spotTime - n.spotTime) <= 0.005);
      const eff = sameTime.map((m) => getEffectiveLane(m.lane, 4, song.nativeLaneCount));
      assert.equal(new Set(eff).size, eff.length, `${stem} at ${n.spotTime} collides on 4-lane layout`);
    }
  }
});

test('density caps respect per-beat physical limit and per-group pacing budget', () => {
  const analysis: AnalysisJson = {
    duration: 4.0,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0],
    downbeats: [0, 2.0],
    events: {
      drums: [
        { onset: 0.0, class: 36, velocity: 100 },
        { onset: 0.125, class: 38, velocity: 90 },
        { onset: 0.25, class: 42, velocity: 85 },
        { onset: 0.375, class: 49, velocity: 80 },
        { onset: 0.5, class: 36, velocity: 100 },
        { onset: 1.0, class: 38, velocity: 100 },
        { onset: 1.5, class: 42, velocity: 100 },
      ],
    },
  };
  const song = buildChartFromAnalysis(analysis, {
    config: { maxEventsPerBeat: 2, maxEventsPerGroup: 4 },
  });
  assert.ok(song.stems.drums.length <= 4, `expected <=4 notes after group cap, got ${song.stems.drums.length}`);
  const beat0 = song.stems.drums.filter((n) => n.spotTime < 0.49);
  assert.ok(beat0.length <= 2, `expected <=2 notes in beat 0, got ${beat0.length}`);
});

test('overlapping holds and hold+tap on the same lane keep strongest priority and preserve collisionGapMs', () => {
  // Single pitched stem where every note maps to the middle lane; verify holds & taps never overlap on the same lane
  // and downbeat holds beat weaker offbeat holds when no free lane exists.
  const analysis: AnalysisJson = {
    duration: 8.0,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
    downbeats: [0, 2.0, 4.0],
    events: {
      bass: [
        { onset: 0.5, offset: 2.3, pitch: 48 }, // weaker offbeat hold running through 2.0 downbeat
        { onset: 2.0, offset: 3.1, pitch: 48 }, // strong downbeat hold on exact same pitch!
        { onset: 2.5, offset: 2.58, pitch: 48 }, // tap landing INSIDE strong downbeat hold
        { onset: 3.15, offset: 3.22, pitch: 48 }, // tap landing 50ms after strong hold tail (<150ms gap)
      ],
      piano: [
        { onset: 0.0, offset: 0.05, pitch: 36 },
        { onset: 0.5, offset: 0.55, pitch: 72 },
      ],
    },
  };
  const song = buildChartFromAnalysis(analysis, {
    config: { holdMinMs: 240, collisionGapMs: 150, maxEventsPerBeat: 4, maxEventsPerGroup: 12 },
  });
  const bass = song.stems.bass;

  // Strong downbeat hold at 2.0s MUST survive in its exact band (lane 1)
  const strongHold = bass.find((n) => Math.abs(n.spotTime - 2.0) < 0.01);
  assert.ok(strongHold, 'downbeat hold at 2.0s must survive');
  assert.equal(strongHold!.type, 'hold');

  // Verify NO two notes on ANY same lane ever overlap (including hold tails + 150ms gap)
  for (let lane = 0; lane < 4; lane++) {
    const inLane = bass.filter((n) => n.lane === lane).sort((a, b) => a.spotTime - b.spotTime);
    for (let i = 1; i < inLane.length; i++) {
      const prevEnd = inLane[i - 1].spotTime + inLane[i - 1].length;
      const gapMs = (inLane[i].spotTime - prevEnd) * 1000;
      assert.ok(
        gapMs >= 149,
        `lane ${lane} overlap: prev ended at ${prevEnd}, next starts at ${inLane[i].spotTime} (gap=${gapMs.toFixed(1)}ms)`
      );
    }
  }
});

test('consecutive taps within collisionGapMs on the same lane nudge order-preserving or drop weaker', () => {
  const analysis: AnalysisJson = {
    duration: 4.0,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0],
    downbeats: [0, 2.0],
    events: {
      drums: [
        { onset: 0.0, class: 36, velocity: 120 }, // lane 0 (strong downbeat)
        { onset: 0.125, class: 35, velocity: 60 }, // lane 0, only 125ms later (<150ms gap, weaker)
      ],
    },
  };
  const song = buildChartFromAnalysis(analysis, {
    config: { collisionGapMs: 150, maxEventsPerBeat: 4 },
  });
  const kicks = song.stems.drums;
  for (let lane = 0; lane < 4; lane++) {
    const inLane = kicks.filter((n) => n.lane === lane).sort((a, b) => a.spotTime - b.spotTime);
    for (let i = 1; i < inLane.length; i++) {
      assert.ok((inLane[i].spotTime - inLane[i - 1].spotTime) * 1000 >= 149);
    }
  }
});

test('hold offsets snap cleanly to offbeat, beat, and downbeat grid lines', () => {
  const analysis: AnalysisJson = {
    duration: 6.0,
    bpm: 120, // 0.5s per beat, 0.25s offbeat, 0.125s 16ths
    beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
    downbeats: [0, 2.0, 4.0],
    events: {
      bass: [
        { onset: 0.02, offset: 0.73, pitch: 40 }, // onset snaps to 0.0 downbeat, offset snaps to 0.75 (offbeat)
        { onset: 2.01, offset: 3.48, pitch: 45 }, // onset snaps to 2.0 downbeat, offset snaps to 3.5 (beat)
        { onset: 3.99, offset: 4.52, pitch: 48 }, // onset snaps to 4.0 downbeat, offset snaps to 4.5 (beat)
      ],
    },
  };
  const song = buildChartFromAnalysis(analysis);
  const bass = song.stems.bass;
  assert.equal(bass.length, 3);
  assert.equal(bass[0].spotTime, 0);
  assert.equal(bass[0].spotTime + bass[0].length, 0.75);
  assert.equal(bass[1].spotTime, 2);
  assert.equal(bass[1].spotTime + bass[1].length, 3.5);
  assert.equal(bass[2].spotTime, 4);
  assert.equal(bass[2].spotTime + bass[2].length, 4.5);
});

test('3+ simultaneous notes on the same beat line survive default beat caps and form chord groups', () => {
  const analysis: AnalysisJson = {
    duration: 4.0,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
    downbeats: [0, 2.0],
    events: {
      guitar: [
        // Beat 0 (downbeat): 3-note chord at exact same beat line under DEFAULT_CHART_CONFIG (maxEventsPerBeat=2)
        { onset: 0.01, offset: 0.10, pitch: 48 },
        { onset: -0.00 + 0.005, offset: 0.10, pitch: 55 },
        { onset: 0.015, offset: 0.10, pitch: 64 },
        // Beat 1 (0.5s): 2-note interval -> must stay UNGROUPED
        { onset: 0.5, offset: 0.6, pitch: 48 },
        { onset: 0.5, offset: 0.6, pitch: 64 },
      ],
      piano: [
        // 4-note chord at downbeat 2.0s across whole range
        { onset: 2.0, offset: 2.1, pitch: 40 },
        { onset: 2.01, offset: 2.1, pitch: 52 },
        { onset: 1.99, offset: 2.1, pitch: 64 },
        { onset: 2.0, offset: 2.1, pitch: 76 },
      ],
    },
  };

  const song = buildChartFromAnalysis(analysis); // Uses DEFAULT_CHART_CONFIG!
  const gBeat0 = song.stems.guitar.filter((n) => n.spotTime === 0);
  assert.equal(gBeat0.length, 3, 'all 3 notes of chord on beat 0 must survive default maxEventsPerBeat=2');
  assert.equal(countIndependentGroupsAtTime(song.stems.guitar, 0), 2, '3-note chord must group into <= 2 touch groups');
  assert.ok(gBeat0.some((n) => Boolean(n.chordId)), '3-note chord must connect adjacent pair via chordId');

  const gBeat1 = song.stems.guitar.filter((n) => n.spotTime === 0.5);
  assert.equal(gBeat1.length, 2);
  assert.ok(gBeat1.every((n) => n.chordId === undefined), '2-note onset must stay ungrouped');

  const pBeat2 = song.stems.piano.filter((n) => n.spotTime === 2.0);
  assert.equal(pBeat2.length, 4);
  assert.equal(countIndependentGroupsAtTime(song.stems.piano, 2.0), 2, '4-note chord must group into <= 2 touch groups');
});

test('group-repeat rhythms preserve the recurring groove across bars even with noisy ghost hits', () => {
  // 3 bars of 4 beats each (120 BPM -> 2s per bar).
  // Core recurring groove plays at bar offsets +0.0, +0.25, +0.75, +1.0, +1.5, +1.75 (6 hits/bar).
  // Bar 2 (start 2.0) also has an unrepeated ghost hit at +1.25 (spot 10) with high velocity!
  // Trimming Bar 2 down to maxEventsPerGroup=6 must drop the unrepeated ghost and keep the matching bar groove.
  const beats = Array.from({ length: 13 }, (_, i) => i * 0.5);
  const downbeats = [0, 2.0, 4.0];
  const grooveOffsets = [0.0, 0.25, 0.75, 1.0, 1.5, 1.75];
  const drums = [
    ...grooveOffsets.map((off) => ({ onset: 0 + off, class: 36, velocity: 90 })),
    ...grooveOffsets.map((off) => ({ onset: 2.0 + off, class: 36, velocity: 75 })),
    { onset: 2.0 + 1.25, class: 38, velocity: 125 }, // unrepeated offbeat/quarter ghost inside Bar 2
    ...grooveOffsets.map((off) => ({ onset: 4.0 + off, class: 36, velocity: 90 })),
  ];

  const song = buildChartFromAnalysis(
    { duration: 7.0, bpm: 120, beats, downbeats, events: { drums } },
    { config: { maxEventsPerBeat: 2, maxEventsPerGroup: 6, collisionGapMs: 150 } }
  );

  const bar1Rel = song.stems.drums.filter((n) => n.spotTime >= 0 && n.spotTime < 2).map((n) => Number((n.spotTime - 0).toFixed(3)));
  const bar2Rel = song.stems.drums.filter((n) => n.spotTime >= 2 && n.spotTime < 4).map((n) => Number((n.spotTime - 2).toFixed(3)));
  const bar3Rel = song.stems.drums.filter((n) => n.spotTime >= 4 && n.spotTime < 6).map((n) => Number((n.spotTime - 4).toFixed(3)));

  assert.deepEqual(bar2Rel, bar1Rel);
  assert.deepEqual(bar3Rel, bar1Rel);
});

test('contiguous 8th-note riffs across a bar remain intact under default settings', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0];
  const downbeats = [0, 2.0, 4.0];
  // 8-note guitar riff in Bar 0 (0.0 -> 1.75 every 0.25s) ascending/stepping in pitch
  const pitches = [48, 50, 52, 55, 57, 55, 52, 50];
  const guitar = pitches.map((pitch, idx) => ({
    onset: idx * 0.25,
    offset: idx * 0.25 + 0.12,
    pitch,
  }));

  const song = buildChartFromAnalysis({
    duration: 4.5,
    bpm: 120,
    beats,
    downbeats,
    events: { guitar },
  });

  assert.equal(song.stems.guitar.length, 8, 'all 8 notes of the contiguous bar riff should survive intact');
});

test('three-tier density rules scale macro sections, gate meso bleed, and thin high-BPM micro clutter', () => {
  // 1) Macro SongFormer sections step smoothly: silence < intro/bridge/outro < verse < pre-chorus < chorus (1.0 ceiling)
  const sections = [
    { start: 0, end: 2, label: 'silence' as const },
    { start: 2, end: 4, label: 'intro' as const },
    { start: 4, end: 6, label: 'verse' as const },
    { start: 6, end: 8, label: 'pre-chorus' as const },
    { start: 8, end: 10, label: 'chorus' as const },
  ];
  assert.equal(getStructureMultiplier(sections, 1, 0.68, 0.8), 0);
  assert.equal(getStructureMultiplier(sections, 3, 0.68, 0.8), 0.68);
  assert.equal(getStructureMultiplier(sections, 5, 0.68, 0.8), 0.8);
  assert.equal(getStructureMultiplier(sections, 7, 0.68, 0.8), 0.9);
  assert.equal(getStructureMultiplier(sections, 9, 0.68, 0.8), 1.0);

  // 2) Meso stemEnergy bleed gate drops quiet RoFormer crosstalk (<0.16) while keeping active beats
  // 3) Fast tempo (150 BPM -> 0.40s/beat, 1.60s/bar): verse bar pacing + stray outer-16th cleanup keep charts breathable
  const beats150 = Array.from({ length: 17 }, (_, i) => Number((i * 0.4).toFixed(3))); // 0..6.4s (4 bars)
  const downbeats150 = [0, 1.6, 3.2, 4.8];
  const pianoEvents = [
    // Bar 0 (0..1.6s, verse): quiet RoFormer bleed (energy=0.05) -> MUST be gated out completely
    { onset: 0.0, offset: 0.2, pitch: 60 },
    { onset: 0.4, offset: 0.6, pitch: 64 },
    // Bar 1 (1.6..3.2s, verse, energy=0.85): 10 dense hits incl. stray outer 16ths (+0.1s, +0.3s)
    { onset: 1.6, offset: 1.7, pitch: 60 },
    { onset: 1.7, offset: 1.75, pitch: 62 }, // stray outer 16th on beat 4
    { onset: 1.8, offset: 1.9, pitch: 64 },
    { onset: 1.9, offset: 1.95, pitch: 65 }, // stray outer 16th on beat 4
    { onset: 2.0, offset: 2.1, pitch: 67 },
    { onset: 2.2, offset: 2.3, pitch: 69 },
    { onset: 2.4, offset: 2.5, pitch: 71 },
    { onset: 2.6, offset: 2.7, pitch: 72 },
    { onset: 2.8, offset: 2.9, pitch: 74 },
    { onset: 3.0, offset: 3.1, pitch: 76 },
    // Bar 2 (3.2..4.8s, chorus, energy=0.95): same dense 8ths -> chorus allows more notes than verse!
    { onset: 3.2, offset: 3.3, pitch: 60 },
    { onset: 3.4, offset: 3.5, pitch: 62 },
    { onset: 3.6, offset: 3.7, pitch: 64 },
    { onset: 3.8, offset: 3.9, pitch: 65 },
    { onset: 4.0, offset: 4.1, pitch: 67 },
    { onset: 4.2, offset: 4.3, pitch: 69 },
    { onset: 4.4, offset: 4.5, pitch: 71 },
    { onset: 4.6, offset: 4.7, pitch: 72 },
  ];
  const pianoEnergy = beats150.map((b) => (b < 1.55 ? 0.05 : b < 3.15 ? 0.85 : 0.95));

  const song = buildChartFromAnalysis({
    duration: 6.5,
    bpm: 150,
    beats: beats150,
    downbeats: downbeats150,
    sections: [
      { start: 0, end: 3.2, label: 'verse' },
      { start: 3.2, end: 6.5, label: 'chorus' },
    ],
    stemEnergy: { piano: pianoEnergy },
    events: { piano: pianoEvents },
  });

  const bar0Notes = song.stems.piano.filter((n) => n.spotTime < 1.59);
  const bar1Notes = song.stems.piano.filter((n) => n.spotTime >= 1.6 && n.spotTime < 3.19);
  const bar2Notes = song.stems.piano.filter((n) => n.spotTime >= 3.2 && n.spotTime < 4.79);

  assert.equal(bar0Notes.length, 0, 'quiet RoFormer bleed (<0.16 stemEnergy) must produce 0 notes');
  assert.ok(bar1Notes.length >= 3 && bar1Notes.length <= 5, `150 BPM verse bar should be paced (${bar1Notes.length})`);
  assert.ok(bar2Notes.length > bar1Notes.length, `chorus bar (${bar2Notes.length}) should feel noticeably fuller than verse bar (${bar1Notes.length})`);
});

test('same-lane same-beat collisions drop the weaker impact note instead of nudging', () => {
  // 5-lane drum mapping keeps low-to-high order across distinct bands
  assert.equal(mapDrumClassToLane(36, 5), 0); // kick
  assert.equal(mapDrumClassToLane(38, 5), 1); // snare
  assert.equal(mapDrumClassToLane(48, 5), 2); // mid tom
  assert.equal(mapDrumClassToLane(42, 5), 4); // hi-hat
  assert.equal(mapDrumClassToLane(49, 5), 4); // crash

  // On 4 lanes, hi-hat (42, vel 60) and crash (49, vel 120) both map to lane 3 at t=0.
  // Crash has stronger impact velocity, so hi-hat must be dropped (not nudged into lane 2).
  const song = buildChartFromAnalysis({
    duration: 4.0,
    bpm: 120,
    beats: [0, 0.5, 1.0, 1.5, 2.0],
    downbeats: [0, 2.0],
    events: {
      drums: [
        { onset: 0.0, class: 42, velocity: 60 },
        { onset: 0.0, class: 49, velocity: 120 },
      ],
      guitar: [
        // Both close low pitches map to lane 0 at t=0 across 40..80 range; higher velocity survives.
        { onset: 0.0, offset: 0.1, pitch: 40, velocity: 55 },
        { onset: 0.0, offset: 0.1, pitch: 42, velocity: 115 },
        { onset: 0.5, offset: 0.6, pitch: 80, velocity: 90 },
      ],
    },
  });

  const drumsAt0 = song.stems.drums.filter((n) => n.spotTime === 0);
  assert.equal(drumsAt0.length, 1, 'weaker same-lane drum hit must be dropped');
  assert.equal(drumsAt0[0].lane, 3, 'surviving crash stays in lane 3');

  const guitarAt0 = song.stems.guitar.filter((n) => n.spotTime === 0);
  assert.equal(guitarAt0.length, 1, 'weaker same-lane pitched hit must be dropped');
  assert.equal(guitarAt0[0].lane, 0, 'surviving guitar hit stays in lane 0');
});

test('staggered overlapping holds and taps never exceed 2 active thumb groups and prefer trimming over dropping', () => {
  const beats = Array.from({ length: 13 }, (_, i) => i * 0.5);
  const downbeats = [0, 2.0, 4.0];
  const song = buildChartFromAnalysis(
    {
      duration: 6.5,
      bpm: 120,
      beats,
      downbeats,
      events: {
        piano: [
          // 3 staggered holds on distinct lanes 0, 1, 2: 0..2.0 (strong downbeat), 0.5..2.0 (weaker beat), 1.0..2.0 (bar midpoint)
          { onset: 0.0, offset: 2.0, pitch: 40 },
          { onset: 0.5, offset: 2.0, pitch: 55 },
          { onset: 1.0, offset: 2.0, pitch: 68 },
          // A tap on lane 3 at 1.5s while holds at 0.0 and 1.0 would still be running
          { onset: 1.5, offset: 1.55, pitch: 82 },
        ],
      },
    },
    { config: { maxEventsPerBeat: 4, maxEventsPerGroup: 12, collisionGapMs: 150, holdMinMs: 240 } }
  );

  const piano = song.stems.piano;
  assert.equal(piano.length, 4, 'all 4 musical onsets should survive via trimming instead of dropping');

  // Verify the weaker 0.5s hold was trimmed cleanly onto grid (<= 1.0 - 0.15 = 0.85 -> 0.75s)
  const h05 = piano.find((n) => n.spotTime === 0.5)!;
  assert.equal(h05.type, 'hold');
  assert.ok(h05.spotTime + h05.length <= 0.851, `expected 0.5s hold trimmed <= 0.85s, got ${h05.spotTime + h05.length}`);

  // At every onset instant, active holds + incoming touch groups <= 2
  const gapSec = 0.15;
  for (const n of piano) {
    const activeHolds = piano.filter(
      (m) => m.spotTime < n.spotTime - 0.005 && m.type === 'hold' && m.spotTime + m.length > n.spotTime - gapSec + 1e-6
    );
    const activeHoldGroups = new Set(activeHolds.map((m) => m.chordId ?? m.id)).size;
    const incomingGroups = countIndependentGroupsAtTime(piano, n.spotTime);
    assert.ok(
      activeHoldGroups + incomingGroups <= 2,
      `at t=${n.spotTime}s activeHolds=${activeHoldGroups} + incoming=${incomingGroups} exceeds 2 thumbs`
    );
  }
});

test('overlapping hold sequence trims earlier hold and avoids jarring tap flurries', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0];
  const downbeats = [0, 2.0];
  const song = buildChartFromAnalysis(
    {
      duration: 4.0,
      bpm: 120,
      beats,
      downbeats,
      events: {
        guitar: [
          { onset: 0.0, offset: 1.5, pitch: 40 },
          { onset: 0.125, offset: 1.5, pitch: 55 },
          { onset: 0.25, offset: 1.5, pitch: 76 },
        ],
      },
    },
    { config: { maxEventsPerBeat: 4, maxEventsPerGroup: 12, collisionGapMs: 150, holdMinMs: 240 } }
  );

  const notes = song.stems.guitar;
  // Sequential hold trimming guarantees no 2 holds overlap across lanes
  for (let i = 0; i < notes.length; i++) {
    if (notes[i].type === 'hold') {
      for (let j = i + 1; j < notes.length; j++) {
        if (notes[j].type === 'hold') {
          assert.ok(
            notes[i].spotTime + notes[i].length <= notes[j].spotTime + 1e-4,
            `earlier hold at ${notes[i].spotTime} must finish before next hold at ${notes[j].spotTime}`
          );
        }
      }
    }
  }
});

test('prunes harmonic overtones (octaves, compound fifths) and enforces monophonic bass purity', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0];
  const downbeats = [0, 2.0];
  const song = buildChartFromAnalysis(
    {
      duration: 4.0,
      bpm: 120,
      beats,
      downbeats,
      events: {
        bass: [
          // Bass plays a note at 1.0s, ML outputs fundamental pitch 36 and octave overtone pitch 48
          { onset: 1.0, offset: 1.4, pitch: 36, velocity: 95 },
          { onset: 1.01, offset: 1.35, pitch: 48, velocity: 65 },
        ],
        guitar: [
          // Guitar plays note at 2.0s, ML outputs fundamental pitch 50 and weaker octave harmonic pitch 62
          { onset: 2.0, offset: 2.5, pitch: 50, velocity: 100 },
          { onset: 2.01, offset: 2.45, pitch: 62, velocity: 65 },
        ],
      },
    },
    { config: { maxEventsPerBeat: 4, maxEventsPerGroup: 12 } }
  );

  // Bass must be strictly monophonic (1 note at 1.0s)
  const bassAt1 = song.stems.bass.filter((n) => Math.abs(n.spotTime - 1.0) < 0.05);
  assert.equal(bassAt1.length, 1, 'bass must strictly enforce monophonic purity (1 note per onset)');

  // Guitar octave overtone (+12 st with lower velocity) must be pruned
  const guitarAt2 = song.stems.guitar.filter((n) => Math.abs(n.spotTime - 2.0) < 0.05);
  assert.equal(guitarAt2.length, 1, 'guitar octave harmonic overtone must be pruned');
});

test('enforces at most one sustained hold per onset cluster across all stems', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0];
  const downbeats = [0, 2.0];
  const song = buildChartFromAnalysis(
    {
      duration: 4.0,
      bpm: 120,
      beats,
      downbeats,
      events: {
        piano: [
          // A 2-note piano chord at 0.0s where both notes have sustained duration
          { onset: 0.0, offset: 0.8, pitch: 48, velocity: 90 },
          { onset: 0.0, offset: 0.8, pitch: 60, velocity: 90 },
        ],
      },
    },
    { config: { maxEventsPerBeat: 4, maxEventsPerGroup: 12 } }
  );

  const pianoAt0 = song.stems.piano.filter((n) => Math.abs(n.spotTime - 0) < 0.05);
  const holdsAt0 = pianoAt0.filter((n) => n.type === 'hold');
  assert.equal(holdsAt0.length, 1, 'only one note in an onset cluster may be a sustained hold');
});

test('stray outer 16ths outside riffs and repeating grooves are pruned across all tempos', () => {
  const beats = [0, 0.6, 1.2, 1.8]; // ~100 BPM (beatDuration = 0.6s)
  const downbeats = [0];
  const song = buildChartFromAnalysis({
    duration: 3.0,
    bpm: 100,
    beats,
    downbeats,
    events: {
      guitar: [
        { onset: 0.0, offset: 0.2, pitch: 48, velocity: 80 },
        // Stray isolated 16th note at subIndex 1 (0.15s) with no riff or groove repeat
        { onset: 0.15, offset: 0.25, pitch: 50, velocity: 70 },
        { onset: 1.2, offset: 1.4, pitch: 52, velocity: 80 },
      ],
    },
  });

  const notes = song.stems.guitar;
  const stray16th = notes.find((n) => Math.abs(n.spotTime - 0.15) < 0.05);
  assert.equal(stray16th, undefined, 'stray 16th note outside riff/groove must be pruned to avoid tap clutter');
});

test('dedupeRawEvents keeps the stronger velocity duplicate within dedupeMs', () => {
  const song = buildChartFromAnalysis(
    {
      duration: 4.0,
      bpm: 120,
      beats: [0, 0.5, 1.0, 1.5, 2.0],
      downbeats: [0, 2.0],
      events: {
        drums: [
          // First duplicate is weak crash (49, vel 50), second is strong crash (49, vel 120).
          // A simultaneous hat (42, vel 90) also maps to lane 3 -> strong crash MUST win!
          { onset: 0.0, class: 49, velocity: 50 },
          { onset: 0.01, class: 49, velocity: 120 },
          { onset: 0.0, class: 42, velocity: 90 },
        ],
      },
    },
    { config: { dedupeMs: 35, maxEventsPerBeat: 4, maxEventsPerGroup: 12 } }
  );
  const at0 = song.stems.drums.filter((n) => n.spotTime === 0);
  assert.equal(at0.length, 1);
  assert.equal(at0[0].lane, 3);
  // Weak first duplicate should have been replaced by stronger vel=120 before lane collision
  assert.equal(at0[0].id, 'drums_1');
});


test('the fallback charter keeps a sustain when the free thumb can take the notes as one bar', () => {
  const held: ChartNote = { id: 'h', stem: 'guitar', spotTime: 1, lane: 0, type: 'hold', length: 2 };
  const tap = (id: string, lane: number): ChartNote => ({ id, stem: 'guitar', spotTime: 2, lane, type: 'tap', length: 0 });
  const notes = [held, tap('t', 0), tap('u', 2)];
  const candidates = new Map(notes.map((n) => [n.id, { id: n.id, priority: 1, strength: 1 } as never]));
  const out = enforceActiveTouchBudget(notes, candidates, [], { maxTouchGroups: 2, collisionGapMs: 70, holdMinMs: 200 } as never);
  assert.equal(out.length, 3);
  assert.equal(out.find((n) => n.id === 'h')!.length, 2);
});
