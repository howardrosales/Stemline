import { useCallback, useRef, useState } from 'react';
import { GamePhase, SPATIAL_STEM_ORDER, StemId } from '../../game/types';
import type { EngineRefs } from './useEngineRefs';

/**
 * Mirrors the engine's stem state into React and onto <body> data attributes,
 * changing only what differs so gameplay causes no needless re-renders.
 */
export function useStemUi({ session }: EngineRefs) {
  const [activeStem, setActiveStem] = useState<StemId>(session.state.activeStem);
  const [availableStems, setAvailableStems] = useState<StemId[]>(session.state.availableStems);
  const [duckedMap, setDuckedMap] = useState<Record<StemId, boolean>>({
    drums: false,
    bass: false,
    guitar: false,
    piano: false,
    other: false,
  });
  const lastUiSyncRef = useRef<{
    activeStem: StemId | null;
    availKey: string;
    duckMask: number;
  }>({ activeStem: null, availKey: '', duckMask: -1 });

  const syncBodyState = useCallback(
    (nextPhase: GamePhase) => {
      const s = session.state;
      document.body.dataset.state = nextPhase;
      document.body.dataset.stem = s.activeStem;
      document.body.dataset.ducked = String(s.stems[s.activeStem].ducked);
    },
    [session]
  );

  const syncStemUi = useCallback(() => {
    const s = session.state;
    const prev = lastUiSyncRef.current;
    const availKey = s.availableStems.join(',');
    let duckMask = 0;
    for (let i = 0; i < SPATIAL_STEM_ORDER.length; i++) {
      if (s.stems[SPATIAL_STEM_ORDER[i]].ducked) duckMask |= 1 << i;
    }

    // Skip React re-renders completely during gameplay when nothing in the HUD changed.
    if (prev.activeStem !== s.activeStem) {
      prev.activeStem = s.activeStem;
      setActiveStem(s.activeStem);
      document.body.dataset.stem = s.activeStem;
    }
    if (prev.availKey !== availKey) {
      prev.availKey = availKey;
      setAvailableStems(s.availableStems);
    }
    if (prev.duckMask !== duckMask) {
      prev.duckMask = duckMask;
      setDuckedMap({
        drums: s.stems.drums.ducked,
        bass: s.stems.bass.ducked,
        guitar: s.stems.guitar.ducked,
        piano: s.stems.piano.ducked,
        other: s.stems.other.ducked,
      });
    }
    const ducked = String(s.stems[s.activeStem].ducked);
    if (document.body.dataset.ducked !== ducked) {
      document.body.dataset.ducked = ducked;
    }
  }, [session]);

  return { activeStem, availableStems, duckedMap, syncBodyState, syncStemUi };
}

export type StemUi = ReturnType<typeof useStemUi>;
