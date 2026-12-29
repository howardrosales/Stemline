/**
 * What one song's road looks like. The structure (kerbs, guard rails, roadside,
 * overdrive) is the same everywhere so progress is always readable; each stem
 * builds it from its own venue's materials, and the song picks the variation.
 *
 * Deterministic: the same song and history always build the same road.
 * Pure data (no canvas, no DOM) so it can be tested and posted to the worker.
 */
import type { SongRecord } from '../../audio/runRecords';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import { SceneChapter, StemScene, sceneChapters, stemScene } from './sceneMood';
import { hashString } from './seeded';

export { hashString, seededRandom } from './seeded';

export interface StemRoadStyle {
  /** Which of the venue's two roadside landmarks lines this song. */
  variant: 0 | 1;
  /** Seeds the order of the set pieces; moves on with every play. */
  seed: number;
  /** Gold reflectors: this stem has been mastered on this song. */
  gold: boolean;
}

export interface RoadSong {
  beatSec: number;
  firstBeat: number;
  stems: Record<StemId, StemRoadStyle>;
  /** Arrangement intensity 0..1, one value per second: the lights breathe with it. */
  intensity: number[];
  /** This run's sky, weather and layout per stem (see sceneMood.ts). */
  scene: Record<StemId, StemScene>;
  /** Lighting cues that follow the song's sections. */
  chapters: SceneChapter[];
}

/** Arrangement intensity per second from all parts, lifted in choruses. */
export function songIntensity(song: HighwaySong): number[] {
  const length = Math.max(1, Math.ceil(song.duration));
  const raw = new Array<number>(length).fill(0);
  for (const stem of SPATIAL_STEM_ORDER) {
    for (const note of song.stems[stem]) {
      const i = Math.floor(note.spotTime);
      if (i >= 0 && i < length) raw[i] += 1;
    }
  }
  // Smooth over a few seconds so it swells instead of flickering.
  const smooth = raw.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(length - 1, i + 3); k++) {
      sum += raw[k];
      count += 1;
    }
    return sum / count;
  });
  const sorted = [...smooth].sort((a, b) => a - b);
  const peak = Math.max(0.001, sorted[Math.floor((sorted.length - 1) * 0.92)]);
  return smooth.map((v, i) => {
    const section = song.sections.find((s) => i >= s.start && i < s.end)?.label;
    const lift = section === 'chorus' ? 0.25 : section === 'silence' ? -0.3 : 0;
    return Math.round(Math.max(0, Math.min(1, v / peak + lift)) * 100) / 100;
  });
}

export function buildRoadSong(
  song: HighwaySong,
  record: SongRecord | null,
  /** Which run this is; each one deals a new scene. */
  take = 0
): RoadSong {
  const stemStyle = (stem: StemId): StemRoadStyle => {
    const base = hashString(`${song.id}|${song.title}|${stem}`);
    return {
      variant: ((base >>> 7) ^ take) & 1 ? 1 : 0,
      seed: (base + Math.imul(record?.plays ?? 0, 7919)) >>> 0,
      gold: record?.mastered.includes(stem) ?? false,
    };
  };
  const beatSec = 60 / Math.max(40, song.bpm || 120);
  const intensity = songIntensity(song);
  const scene = {} as Record<StemId, StemScene>;
  for (const stem of SPATIAL_STEM_ORDER) scene[stem] = stemScene(song, stem, take);
  return {
    scene,
    chapters: sceneChapters(song, intensity, beatSec, take),
    beatSec,
    firstBeat: song.beats[0] ?? 0,
    stems: {
      drums: stemStyle('drums'),
      bass: stemStyle('bass'),
      guitar: stemStyle('guitar'),
      piano: stemStyle('piano'),
      other: stemStyle('other'),
    },
    intensity,
  };
}
