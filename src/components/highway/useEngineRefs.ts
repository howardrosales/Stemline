import { RefObject, useMemo, useRef, useState } from 'react';
import { loadRecords } from '../../audio/runRecords';
import { loadScrollPrefs, scrollSpeedFor } from '../../audio/scrollPrefs';
import type { StemAudioEngine } from '../../audio/stemSynth';
import type { PlayableSongBundle } from '../../model/bundle';
import { loadTierPrefs } from '../../audio/tierPrefs';
import { loadUserPrefs } from '../../audio/trackLibraryStorage';
import { DEMO_SONGS } from '../../game/demoSongs';
import { createInitialState } from '../../game/engine';
import type { HighwayRenderer } from '../../game/renderer';
import type { EngineState } from '../../game/types';
import { Drill, arrangedSong } from './helpers';

/**
 * What the player had saved at launch, and the mutable objects the 60fps loop
 * works on. The refs keep their identity for the life of the game, so callbacks
 * that depend on them never change.
 */
export function useEngineRefs() {
  const initialPrefs = useMemo(() => loadUserPrefs(), []);
  const initialBundle = useMemo<PlayableSongBundle>(() => {
    if (initialPrefs.lastSongId) {
      const demo = DEMO_SONGS.find((b) => b.song.id === initialPrefs.lastSongId);
      if (demo) return demo;
    }
    return DEMO_SONGS[0];
  }, [initialPrefs.lastSongId]);
  const initialScrollPrefs = useMemo(() => loadScrollPrefs(), []);
  const initialTierPrefs = useMemo(() => loadTierPrefs(loadRecords()), []);

  // Built once: laying out a chart is too much work to repeat on every render.
  const [stateRef] = useState<RefObject<EngineState>>(() => ({
    current: createInitialState(
      arrangedSong(initialTierPrefs, initialBundle),
      initialPrefs.laneCount,
      scrollSpeedFor(initialScrollPrefs, initialBundle.song)
    ),
  }));

  return {
    initialPrefs,
    initialBundle,
    initialScrollPrefs,
    initialTierPrefs,
    stateRef,
    /** The song selected on the menu, or being played. */
    bundleRef: useRef<PlayableSongBundle>(initialBundle),
    mountRef: useRef<HTMLDivElement | null>(null),
    rendererRef: useRef<HighwayRenderer | null>(null),
    audioRef: useRef<StemAudioEngine | null>(null),
    /** pointerId -> lane */
    activePointersRef: useRef<Map<number, number>>(new Map()),
    wakeRenderRef: useRef<() => void>(() => {}),
    /**
     * Seconds left on a 3-2-1 (start or resume). While above 0 the chart and audio
     * are held and only the venue animates.
     */
    countdownRef: useRef<number>(0),
    /** True while the song position waits for the sound to reach the speaker. */
    clockHeldRef: useRef<boolean>(false),
    drillRef: useRef<Drill | null>(null),
  };
}

export type EngineRefs = ReturnType<typeof useEngineRefs>;
