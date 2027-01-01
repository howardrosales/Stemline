/**
 * What the renderer needs to know about the song to dress the stage.
 *
 * Deterministic: the same song always gets the same room.
 * Pure data (no canvas, no DOM) so it can be tested and posted to the worker.
 */
import type { SongRecord } from '../../model/records';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../types';
import { Mood, songMood } from './stageModel';

export interface RoadSong {
  beatSec: number;
  firstBeat: number;
  /** The room's colours, from the song's tempo and how busy it is. */
  mood: Mood;
  /** Gold trim on a zone: that stem has been mastered on this song. */
  gold: Record<StemId, boolean>;
}

export function buildRoadSong(song: HighwaySong, record: SongRecord | null): RoadSong {
  const gold = {} as Record<StemId, boolean>;
  for (const stem of SPATIAL_STEM_ORDER) gold[stem] = record?.mastered.includes(stem) ?? false;
  return {
    beatSec: 60 / Math.max(40, song.bpm || 120),
    firstBeat: song.beats[0] ?? 0,
    mood: songMood(song),
    gold,
  };
}
