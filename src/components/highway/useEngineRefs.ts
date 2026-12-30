import { useMemo, useRef, useState } from 'react';
import { scrollSpeedFor } from '../../game/meta/scrollSpeed';
import type { PlayableSongBundle } from '../../model/bundle';
import { loadScrollPrefs, loadTierPrefs, loadUserPrefs } from '../../storage/preferences';
import { loadRecords } from '../../storage/records';
import { DEMO_SONGS } from '../../game/demoSongs';
import { createInitialState } from '../../game/engine';
import type { HighwayRenderer } from '../../game/renderer';
import { GameSession } from '../../session/gameSession';
import { arrangedSong } from './helpers';

/**
 * What the player had saved at launch, and the session and objects the
 * 60fps loop works on. The refs keep their identity for the life of the game, so callbacks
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
  const [session] = useState(
    () =>
      new GameSession(
        createInitialState(
          arrangedSong(initialTierPrefs, initialBundle),
          initialPrefs.laneCount,
          scrollSpeedFor(initialScrollPrefs, initialBundle.song)
        )
      )
  );

  return {
    initialPrefs,
    initialBundle,
    initialScrollPrefs,
    initialTierPrefs,
    /** The current run: engine state, countdown, held pointers and audio. */
    session,
    /** The song selected on the menu, or being played. */
    bundleRef: useRef<PlayableSongBundle>(initialBundle),
    mountRef: useRef<HTMLDivElement | null>(null),
    rendererRef: useRef<HighwayRenderer | null>(null),
    /** Set by the game loop: redraws after a change made while it is idle. */
    wakeRenderRef: useRef<() => void>(() => {}),
  };
}

export type EngineRefs = ReturnType<typeof useEngineRefs>;
