import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollPrefs, chooseSpeed, forgetSongSpeed, scrollSpeedFor } from '../../game/meta/scrollSpeed';
import type { PlayableSongBundle } from '../../model/bundle';
import { TierPrefs, forgetSongTier } from '../../game/meta/tierPrefs';
import { saveScrollPrefs, saveTierPrefs, saveUserPrefs } from '../../storage/preferences';
import {
  setLaneCount as applyLaneCount,
  setScrollSpeed as applyScrollSpeed,
} from '../../game/engine';
import { flowAt, flowFor } from '../../game/flow';
import type { EngineState, LaneCount } from '../../game/types';
import type { EngineRefs } from './useEngineRefs';
import { arrangedSong } from './helpers';

/** The saved value, or else "on" unless the system asks for reduced motion. */
const motionDefault = (saved: boolean | undefined) =>
  saved ??
  !(
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  );

/** Everything the player can set, applied to the running engine and saved. */
export function usePlayerSettings(refs: EngineRefs) {
  const { initialPrefs, initialScrollPrefs, initialTierPrefs } = refs;
  const { stateRef, rendererRef, drillRef, activePointersRef, wakeRenderRef } = refs;

  // --- Difficulty tiers -----------------------------------------------------
  const tierPrefsRef = useRef<TierPrefs>(initialTierPrefs);
  const [tierPrefs, setTierPrefsState] = useState<TierPrefs>(initialTierPrefs);
  const arranged = useCallback(
    (bundle: PlayableSongBundle) => arrangedSong(tierPrefsRef.current, bundle),
    []
  );
  const commitTierPrefs = useCallback((next: TierPrefs) => {
    tierPrefsRef.current = next;
    setTierPrefsState(next);
    saveTierPrefs(next);
  }, []);

  // --- Scroll speed and lanes -----------------------------------------------
  const scrollPrefsRef = useRef<ScrollPrefs>(initialScrollPrefs);
  const [scrollPrefs, setScrollPrefsState] = useState<ScrollPrefs>(initialScrollPrefs);
  const [scrollSpeed, setScrollSpeed] = useState<number>(stateRef.current.scrollSpeed);

  /** Saves the scroll speed choices and applies the result to the selected song. */
  const commitScrollPrefs = useCallback(
    (next: ScrollPrefs) => {
      scrollPrefsRef.current = next;
      setScrollPrefsState(next);
      saveScrollPrefs(next);
      stateRef.current = applyScrollSpeed(
        stateRef.current,
        scrollSpeedFor(next, stateRef.current.song)
      );
      setScrollSpeed(stateRef.current.scrollSpeed);
      wakeRenderRef.current();
    },
    [stateRef, wakeRenderRef]
  );

  const changeScrollSpeed = useCallback(
    (speed: number) => {
      commitScrollPrefs(chooseSpeed(scrollPrefsRef.current, stateRef.current.song, speed));
    },
    [commitScrollPrefs, stateRef]
  );

  /** Drops a deleted song from the copies held here; storage is already clear of it. */
  const dropSongChoices = useCallback((songId: string) => {
    tierPrefsRef.current = forgetSongTier(tierPrefsRef.current, songId);
    setTierPrefsState(tierPrefsRef.current);
    scrollPrefsRef.current = forgetSongSpeed(scrollPrefsRef.current, songId);
    setScrollPrefsState(scrollPrefsRef.current);
  }, []);

  const [laneCount, setLaneCountState] = useState<LaneCount>(initialPrefs.laneCount);
  const changeLaneCount = useCallback(
    (count: LaneCount) => {
      activePointersRef.current.clear();
      stateRef.current = applyLaneCount(stateRef.current, count);
      setLaneCountState(count);
      saveUserPrefs({ laneCount: count });
      document.body.dataset.lanes = String(count);
      wakeRenderRef.current();
    },
    [activePointersRef, stateRef, wakeRenderRef]
  );

  // --- Timing ---------------------------------------------------------------
  const [inputOffsetMs, setInputOffsetMs] = useState<number>(initialPrefs.inputOffsetMs ?? 0);
  const inputOffsetRef = useRef<number>(inputOffsetMs);
  const changeInputOffset = useCallback(
    (ms: number) => {
      inputOffsetRef.current = ms;
      setInputOffsetMs(ms);
      stateRef.current = {
        ...stateRef.current,
        inputOffsetSec: (ms / 1000) * (drillRef.current?.view.rate ?? 1),
      };
      saveUserPrefs({ inputOffsetMs: ms });
    },
    [drillRef, stateRef]
  );

  // Players who already dialled in an offset keep their feel; everyone else gets
  // the automatic correction. Decided once, then remembered.
  const [latencySync, setLatencySync] = useState<boolean>(
    () => initialPrefs.latencySync ?? !initialPrefs.inputOffsetMs
  );
  const latencySyncRef = useRef<boolean>(latencySync);
  useEffect(() => {
    saveUserPrefs({ latencySync: latencySyncRef.current });
  }, []);
  const toggleLatencySync = useCallback(() => {
    const next = !latencySyncRef.current;
    latencySyncRef.current = next;
    setLatencySync(next);
    saveUserPrefs({ latencySync: next });
  }, []);

  // --- Motion ---------------------------------------------------------------
  const [venueMotion, setVenueMotion] = useState<boolean>(() =>
    motionDefault(initialPrefs.venueMotion)
  );
  const venueMotionRef = useRef<boolean>(venueMotion);
  const toggleVenueMotion = useCallback(() => {
    const next = !venueMotionRef.current;
    venueMotionRef.current = next;
    setVenueMotion(next);
    rendererRef.current?.setMotion(next);
    saveUserPrefs({ venueMotion: next });
    wakeRenderRef.current();
  }, [rendererRef, wakeRenderRef]);

  const [sectionFlow, setSectionFlow] = useState<boolean>(() =>
    motionDefault(initialPrefs.sectionFlow)
  );
  const sectionFlowRef = useRef<boolean>(sectionFlow);
  const toggleSectionFlow = useCallback(() => {
    const next = !sectionFlowRef.current;
    sectionFlowRef.current = next;
    setSectionFlow(next);
    saveUserPrefs({ sectionFlow: next });
    rendererRef.current?.refreshFlow();
    wakeRenderRef.current();
  }, [rendererRef, wakeRenderRef]);

  const flowOf = useCallback(
    (song: EngineState['song']) => (sectionFlowRef.current ? flowFor(song) : null),
    []
  );
  /** Scroll speed as it is drawn at `time`: the player's speed times the section flow. */
  const speedAt = useCallback(
    (s: EngineState, time: number) => s.scrollSpeed * flowAt(flowOf(s.song), time),
    [flowOf]
  );

  return {
    tierPrefs,
    tierPrefsRef,
    arranged,
    commitTierPrefs,
    scrollPrefs,
    scrollPrefsRef,
    scrollSpeed,
    setScrollSpeed,
    commitScrollPrefs,
    dropSongChoices,
    changeScrollSpeed,
    laneCount,
    changeLaneCount,
    inputOffsetMs,
    inputOffsetRef,
    changeInputOffset,
    latencySync,
    latencySyncRef,
    toggleLatencySync,
    venueMotion,
    venueMotionRef,
    toggleVenueMotion,
    sectionFlow,
    toggleSectionFlow,
    flowOf,
    speedAt,
  };
}

export type PlayerSettings = ReturnType<typeof usePlayerSettings>;
