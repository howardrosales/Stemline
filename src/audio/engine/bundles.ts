/** The song bundles the audio engine can play. */
import type { AnalysisJson } from '../../game/charting';
import type { DemoSongBundle } from '../../game/demoSongs';
import type { HighwaySong, StemId } from '../../game/types';
import type { AudioSourceData } from '../zipLoader';

export interface RealStemSongBundle {
  song: HighwaySong;
  audioBuffers: Partial<Record<StemId, AudioSourceData>>;
  backingAudio?: AudioSourceData;
  /** The separator's analysis.json, kept so the track can be shared as it arrived. */
  analysis?: AnalysisJson;
}

export type PlayableSongBundle = DemoSongBundle | RealStemSongBundle;

/** Demo songs are synthesised live; everything else plays decoded stems. */
export function isDemoBundle(bundle: PlayableSongBundle): bundle is DemoSongBundle {
  return 'synthEvents' in bundle;
}
