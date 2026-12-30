/** Telling apart the song bundles the audio engine can play (see model/bundle.ts). */
import type { DemoSongBundle, PlayableSongBundle } from '../../model/bundle';

/** Demo songs are synthesised live; everything else plays decoded stems. */
export function isDemoBundle(bundle: PlayableSongBundle): bundle is DemoSongBundle {
  return 'synthEvents' in bundle;
}
