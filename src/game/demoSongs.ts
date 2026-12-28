import { enforceMobileGroupLimit } from './engine';
import { makeTwoThumbPlayable } from './twoThumbs';
import { ChartNote, HighwaySong, SongSection, StemId } from './types';

export interface SynthEvent {
  stem: StemId;
  time: number;
  duration: number;
  freq?: number; // pitched stems
  drumKind?: 'kick' | 'snare' | 'hat' | 'clap' | 'tom';
  gain: number;
}

export interface DemoSongBundle {
  song: HighwaySong;
  synthEvents: SynthEvent[];
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Song 1: Midnight Drive (112 BPM, 8 bars, 5 active stems)
 * Gives an immediate musical groove with taps, holds, and bar-connected chords.
 */
function buildMidnightDrive(): DemoSongBundle {
  const bpm = 112;
  const beat = 60 / bpm; // ~0.5357s
  const bars = 8;
  const leadBeats = 2; // gentle visual runway before beat 0 hits
  const totalBeats = leadBeats + bars * 4;
  const duration = totalBeats * beat;

  const t = (b: number) => (leadBeats + b) * beat;

  const beats: number[] = [];
  const downbeats: number[] = [];
  for (let b = 0; b < totalBeats; b++) {
    beats.push(b * beat);
    if (b >= leadBeats && (b - leadBeats) % 4 === 0) {
      downbeats.push(b * beat);
    }
  }

  const sections: SongSection[] = [
    { start: 0, end: t(16), label: 'verse' },
    { start: t(16), end: duration, label: 'chorus' },
  ];

  const drums: ChartNote[] = [];
  const bass: ChartNote[] = [];
  const guitar: ChartNote[] = [];
  const piano: ChartNote[] = [];
  const other: ChartNote[] = [];
  const synthEvents: SynthEvent[] = [];

  let idSeq = 0;
  const nextId = (prefix: string) => `${prefix}_${++idSeq}`;

  // Chords across 8 bars: Am7 | Fmaj7 | Cmaj7 | G6 (×2)
  const chordRoots = [57, 53, 48, 55, 57, 53, 48, 55];
  const chordVoicings = [
    [60, 64, 67], // Am7
    [57, 60, 64], // Fmaj7
    [55, 59, 64], // Cmaj7
    [55, 59, 62], // G6
    [60, 64, 67],
    [57, 60, 64],
    [55, 59, 64],
    [55, 59, 62],
  ];

  for (let bar = 0; bar < bars; bar++) {
    const b0 = bar * 4;
    const isChorus = bar >= 4;

    // ── DRUMS (all taps; lane 0 kick, 1 snare, 2 hat, 3 tom, 4 clap/open) ──
    const kickBeats = isChorus ? [0, 1.5, 2, 3.5] : [0, 2, 2.5];
    for (const kb of kickBeats) {
      const time = t(b0 + kb);
      drums.push({ id: nextId('d'), stem: 'drums', spotTime: time, lane: 0, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.18, drumKind: 'kick', gain: 0.9 });
    }
    for (const sb of [1, 3]) {
      const time = t(b0 + sb);
      const chordId = isChorus ? nextId('dc') : undefined;
      drums.push({
        id: nextId('d'),
        stem: 'drums',
        spotTime: time,
        lane: 1,
        type: 'tap',
        length: 0,
        chordId,
      });
      synthEvents.push({ stem: 'drums', time, duration: 0.14, drumKind: 'snare', gain: 0.72 });
      if (isChorus) {
        drums.push({
          id: nextId('d'),
          stem: 'drums',
          spotTime: time,
          lane: 4,
          type: 'tap',
          length: 0,
          chordId,
        });
        synthEvents.push({ stem: 'drums', time, duration: 0.1, drumKind: 'clap', gain: 0.45 });
      }
    }
    const hatSteps = isChorus ? [0.5, 1.5, 2.5, 3.5] : [0.5, 1.5, 3.5];
    for (const hb of hatSteps) {
      const time = t(b0 + hb);
      drums.push({ id: nextId('d'), stem: 'drums', spotTime: time, lane: 2, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.05, drumKind: 'hat', gain: 0.35 });
    }
    if (bar === 3 || bar === 7) {
      const time = t(b0 + 3.5);
      drums.push({ id: nextId('d'), stem: 'drums', spotTime: time, lane: 3, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.18, drumKind: 'tom', gain: 0.55 });
    }

    // ── BASS (warm groove mixing holds + taps in lanes 0..2) ──
    const rootMidi = chordRoots[bar] - 12;
    const fifthMidi = rootMidi + 7;
    const octaveMidi = rootMidi + 12;

    const bassHoldTime = t(b0);
    const bassHoldLen = 1.45 * beat;
    bass.push({
      id: nextId('b'),
      stem: 'bass',
      spotTime: bassHoldTime,
      lane: bar % 2 === 0 ? 0 : 1,
      type: 'hold',
      length: bassHoldLen,
    });
    synthEvents.push({
      stem: 'bass',
      time: bassHoldTime,
      duration: bassHoldLen,
      freq: midiToHz(rootMidi),
      gain: 0.65,
    });

    const bTap1 = t(b0 + 2);
    bass.push({
      id: nextId('b'),
      stem: 'bass',
      spotTime: bTap1,
      lane: 2,
      type: 'tap',
      length: 0,
    });
    synthEvents.push({
      stem: 'bass',
      time: bTap1,
      duration: 0.28,
      freq: midiToHz(octaveMidi),
      gain: 0.58,
    });

    const bTap2 = t(b0 + 2.5);
    bass.push({
      id: nextId('b'),
      stem: 'bass',
      spotTime: bTap2,
      lane: 1,
      type: 'tap',
      length: 0,
    });
    synthEvents.push({
      stem: 'bass',
      time: bTap2,
      duration: 0.25,
      freq: midiToHz(fifthMidi),
      gain: 0.56,
    });

    const bHold2 = t(b0 + 3);
    const bHold2Len = 0.85 * beat;
    bass.push({
      id: nextId('b'),
      stem: 'bass',
      spotTime: bHold2,
      lane: 0,
      type: 'hold',
      length: bHold2Len,
    });
    synthEvents.push({
      stem: 'bass',
      time: bHold2,
      duration: bHold2Len,
      freq: midiToHz(rootMidi),
      gain: 0.6,
    });

    // ── GUITAR (bar-connected chords + syncopated strums + holds) ──
    const voicing = chordVoicings[bar];
    const gChord1 = nextId('gc');
    const gTime1 = t(b0);
    const gLen1 = isChorus ? 0.9 * beat : 0;
    guitar.push({
      id: nextId('g'),
      stem: 'guitar',
      spotTime: gTime1,
      lane: 1,
      type: gLen1 > 0 ? 'hold' : 'tap',
      length: gLen1,
      chordId: gChord1,
    });
    guitar.push({
      id: nextId('g'),
      stem: 'guitar',
      spotTime: gTime1,
      lane: 3,
      type: gLen1 > 0 ? 'hold' : 'tap',
      length: gLen1,
      chordId: gChord1,
    });
    for (const m of voicing) {
      synthEvents.push({
        stem: 'guitar',
        time: gTime1,
        duration: gLen1 > 0 ? gLen1 : 0.24,
        freq: midiToHz(m),
        gain: 0.24,
      });
    }

    const gTime2 = t(b0 + 1.5);
    guitar.push({ id: nextId('g'), stem: 'guitar', spotTime: gTime2, lane: 2, type: 'tap', length: 0 });
    synthEvents.push({
      stem: 'guitar',
      time: gTime2,
      duration: 0.2,
      freq: midiToHz(voicing[1] + 12),
      gain: 0.26,
    });

    const gChord2 = nextId('gc');
    const gTime3 = t(b0 + 2.5);
    guitar.push({
      id: nextId('g'),
      stem: 'guitar',
      spotTime: gTime3,
      lane: 0,
      type: 'tap',
      length: 0,
      chordId: gChord2,
    });
    guitar.push({
      id: nextId('g'),
      stem: 'guitar',
      spotTime: gTime3,
      lane: 4,
      type: 'tap',
      length: 0,
      chordId: gChord2,
    });
    for (const m of voicing) {
      synthEvents.push({
        stem: 'guitar',
        time: gTime3,
        duration: 0.28,
        freq: midiToHz(m),
        gain: 0.22,
      });
    }

    // ── PIANO (melodic arpeggios + upper-register holds) ──
    const pNotes = [
      { beatOffset: 0.5, lane: 2, midi: voicing[0] + 12, len: 0 },
      { beatOffset: 1.0, lane: 3, midi: voicing[1] + 12, len: 0 },
      { beatOffset: 2.0, lane: 4, midi: voicing[2] + 12, len: 0.85 * beat },
      { beatOffset: 3.5, lane: 3, midi: voicing[1] + 12, len: 0 },
    ];
    for (const pn of pNotes) {
      const pTime = t(b0 + pn.beatOffset);
      piano.push({
        id: nextId('p'),
        stem: 'piano',
        spotTime: pTime,
        lane: pn.lane,
        type: pn.len > 0 ? 'hold' : 'tap',
        length: pn.len,
      });
      synthEvents.push({
        stem: 'piano',
        time: pTime,
        duration: pn.len > 0 ? pn.len : 0.3,
        freq: midiToHz(pn.midi),
        gain: 0.34,
      });
    }

    // ── OTHER (spacious analog synth holds, prominent in chorus) ──
    const oTime = t(b0);
    const oLen = isChorus ? 1.8 * beat : 2.8 * beat;
    const oChord = isChorus ? nextId('oc') : undefined;
    other.push({
      id: nextId('o'),
      stem: 'other',
      spotTime: oTime,
      lane: isChorus ? 1 : 2,
      type: 'hold',
      length: oLen,
      chordId: oChord,
    });
    if (isChorus) {
      other.push({
        id: nextId('o'),
        stem: 'other',
        spotTime: oTime,
        lane: 4,
        type: 'hold',
        length: oLen,
        chordId: oChord,
      });
      const oTime2 = t(b0 + 2);
      other.push({
        id: nextId('o'),
        stem: 'other',
        spotTime: oTime2,
        lane: 2,
        type: 'hold',
        length: 1.5 * beat,
      });
      synthEvents.push({
        stem: 'other',
        time: oTime2,
        duration: 1.5 * beat,
        freq: midiToHz(voicing[2]),
        gain: 0.22,
      });
    }
    for (const m of voicing) {
      synthEvents.push({
        stem: 'other',
        time: oTime,
        duration: oLen,
        freq: midiToHz(m),
        gain: 0.14,
      });
    }
  }

  return {
    song: {
      id: 'midnight-drive',
      title: 'Midnight Drive',
      bpm,
      duration,
      beats,
      downbeats,
      sections,
      stems: {
        drums: enforceMobileGroupLimit(drums, 2),
        bass: enforceMobileGroupLimit(bass, 2),
        guitar: enforceMobileGroupLimit(guitar, 2),
        piano: enforceMobileGroupLimit(piano, 2),
        other: enforceMobileGroupLimit(other, 2),
      },
    },
    synthEvents,
  };
}

/**
 * Song 2: Dry Groove (104 BPM, 8 bars, 3 active stems only)
 * Piano and Other intentionally empty so the presence rule hides their chips.
 */
function buildDryGroove(): DemoSongBundle {
  const bpm = 104;
  const beat = 60 / bpm;
  const bars = 8;
  const leadBeats = 2;
  const totalBeats = leadBeats + bars * 4;
  const duration = totalBeats * beat;
  const t = (b: number) => (leadBeats + b) * beat;

  const beats: number[] = [];
  const downbeats: number[] = [];
  for (let b = 0; b < totalBeats; b++) {
    beats.push(b * beat);
    if (b >= leadBeats && (b - leadBeats) % 4 === 0) {
      downbeats.push(b * beat);
    }
  }

  const drums: ChartNote[] = [];
  const bass: ChartNote[] = [];
  const guitar: ChartNote[] = [];
  const synthEvents: SynthEvent[] = [];

  let idSeq = 0;
  const nextId = (prefix: string) => `${prefix}_${++idSeq}`;
  const roots = [52, 52, 55, 50, 52, 52, 57, 55];

  for (let bar = 0; bar < bars; bar++) {
    const b0 = bar * 4;

    // Drums
    for (const kb of [0, 1.5, 2.5]) {
      const time = t(b0 + kb);
      drums.push({ id: nextId('dd'), stem: 'drums', spotTime: time, lane: 0, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.18, drumKind: 'kick', gain: 0.92 });
    }
    for (const sb of [1, 3]) {
      const time = t(b0 + sb);
      drums.push({ id: nextId('dd'), stem: 'drums', spotTime: time, lane: 2, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.14, drumKind: 'snare', gain: 0.72 });
    }
    for (const hb of [0.5, 2.0, 3.5]) {
      const time = t(b0 + hb);
      drums.push({ id: nextId('dd'), stem: 'drums', spotTime: time, lane: 4, type: 'tap', length: 0 });
      synthEvents.push({ stem: 'drums', time, duration: 0.05, drumKind: 'hat', gain: 0.34 });
    }

    // Bass
    const root = roots[bar] - 12;
    bass.push({
      id: nextId('db'),
      stem: 'bass',
      spotTime: t(b0),
      lane: 0,
      type: 'hold',
      length: 1.3 * beat,
    });
    synthEvents.push({
      stem: 'bass',
      time: t(b0),
      duration: 1.3 * beat,
      freq: midiToHz(root),
      gain: 0.68,
    });
    bass.push({ id: nextId('db'), stem: 'bass', spotTime: t(b0 + 2), lane: 1, type: 'tap', length: 0 });
    synthEvents.push({
      stem: 'bass',
      time: t(b0 + 2),
      duration: 0.25,
      freq: midiToHz(root + 7),
      gain: 0.6,
    });
    bass.push({ id: nextId('db'), stem: 'bass', spotTime: t(b0 + 3), lane: 2, type: 'tap', length: 0 });
    synthEvents.push({
      stem: 'bass',
      time: t(b0 + 3),
      duration: 0.25,
      freq: midiToHz(root + 10),
      gain: 0.6,
    });

    // Guitar stabs
    const cId = nextId('dgc');
    const gt = t(b0 + 1);
    guitar.push({ id: nextId('dg'), stem: 'guitar', spotTime: gt, lane: 1, type: 'tap', length: 0, chordId: cId });
    guitar.push({ id: nextId('dg'), stem: 'guitar', spotTime: gt, lane: 3, type: 'tap', length: 0, chordId: cId });
    for (const m of [roots[bar] + 7, roots[bar] + 10, roots[bar] + 14]) {
      synthEvents.push({ stem: 'guitar', time: gt, duration: 0.22, freq: midiToHz(m), gain: 0.26 });
    }
    const gt2 = t(b0 + 2.5);
    guitar.push({ id: nextId('dg'), stem: 'guitar', spotTime: gt2, lane: 4, type: 'hold', length: 1.0 * beat });
    synthEvents.push({
      stem: 'guitar',
      time: gt2,
      duration: 1.0 * beat,
      freq: midiToHz(roots[bar] + 14),
      gain: 0.26,
    });
  }

  return {
    song: {
      id: 'dry-groove',
      title: 'Dry Groove',
      bpm,
      duration,
      beats,
      downbeats,
      sections: [{ start: 0, end: duration, label: 'verse' }],
      stems: {
        drums: enforceMobileGroupLimit(drums, 2),
        bass: enforceMobileGroupLimit(bass, 2),
        guitar: enforceMobileGroupLimit(guitar, 2),
        piano: [],
        other: [],
      },
    },
    synthEvents,
  };
}

const BUILT_DEMOS: readonly DemoSongBundle[] = [
  buildMidnightDrive(),
  buildDryGroove(),
];

export const DEMO_SONGS: readonly DemoSongBundle[] = BUILT_DEMOS.map((b) => ({
  ...b,
  song: makeTwoThumbPlayable(b.song),
}));
