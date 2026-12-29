/**
 * Test data only: a chart shaped like the audio engines' output (conservative,
 * two-thumb safe) with a transcription that heard more than was charted.
 */
import { enforceTwoThumbs } from './twoThumbs';
import type { TierEvents } from './tiers';
import { ChartNote, HighwaySong, LaneCount, SongSection, SPATIAL_STEM_ORDER } from './types';

export function seededChart(seed: number, bpm: number, native: LaneCount) {
  let s = seed * 2654435761;
  const rand = () => ((s = (Math.imul(s ^ (s >>> 15), 2246822519) + 1) >>> 0) / 4294967296);
  const beat = 60 / bpm;
  const bars = 48;
  const beats = Array.from({ length: bars * 4 }, (_, i) => i * beat);
  const downbeats = beats.filter((_, i) => i % 4 === 0);
  const labels: SongSection['label'][] = ['intro', 'verse', 'chorus', 'verse', 'chorus', 'outro'];
  const sections = labels.map((label, i) => ({ label, start: i * 8 * 4 * beat, end: (i + 1) * 8 * 4 * beat }));
  const events: TierEvents = {};
  const stems = {} as HighwaySong['stems'];
  for (const stem of SPATIAL_STEM_ORDER) {
    const notes: ChartNote[] = [];
    events[stem] = [];
    let holdUntil = 0;
    for (let i = 0; i < bars * 16; i++) {
      const sub = i % 4;
      const t = (i * beat) / 4;
      const heard = rand() < (sub === 0 ? 0.85 : sub === 2 ? 0.6 : 0.25);
      if (!heard) continue;
      events[stem]!.push({
        onset: t + (rand() - 0.5) * 0.02,
        offset: t + 0.1,
        pitch: 40 + Math.floor(rand() * 30),
        velocity: 50 + Math.floor(rand() * 70),
        ...(stem === 'drums' ? { class: [36, 38, 42, 45, 49][Math.floor(rand() * 5)] } : {}),
      });
      // The engines keep the backbone and drop most of the rest.
      if (t < holdUntil || !(sub === 0 ? rand() < 0.75 : sub === 2 && rand() < 0.3)) continue;
      const lane = Math.floor(rand() * native);
      const length = stem !== 'drums' && sub === 0 && rand() < 0.12 ? beat * 1.5 : 0;
      notes.push({ id: `${stem}_a${i}`, stem, spotTime: t, lane, type: length ? 'hold' : 'tap', length });
      if (rand() < 0.07) {
        notes.push({ id: `${stem}_b${i}`, stem, spotTime: t, lane: (lane + 2) % native, type: length ? 'hold' : 'tap', length });
      }
      if (length) holdUntil = t + length + 0.2;
    }
    stems[stem] = enforceTwoThumbs(notes, native);
  }
  const song: HighwaySong = {
    id: `fixture-${seed}`,
    title: 'Fixture',
    bpm,
    duration: bars * 4 * beat + 1,
    nativeLaneCount: native,
    beats,
    downbeats,
    sections,
    stems,
  };
  return { song, events };
}
