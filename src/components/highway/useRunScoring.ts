import { RefObject, useCallback, useRef } from 'react';
import { loadRecords, recordFor } from '../../audio/runRecords';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import {
  IDLE_ROAD,
  ROAD_LEVEL_NAMES,
  RoadProgress,
  roadPlan,
} from '../../game/rendering/roadProgress';
import { PALETTES, WEATHER_NAMES, stemScene } from '../../game/rendering/sceneMood';
import { RunScorer, ScoreCallout } from '../../game/scoring/scorer';
import { SPATIAL_STEM_ORDER, STEM_LABELS, StemId } from '../../game/types';
import { RunHudHandle, paintStemMeter } from '../RunHud';
import type { EngineRefs } from './useEngineRefs';
import { SCENE_TAKE_KEY, readSceneTake } from './helpers';

/**
 * The scorer for the current run and everything drawn from it: the HUD numbers,
 * stem meters, callouts, the road the player builds and the sky above it.
 */
export function useRunScoring(
  { stateRef, rendererRef }: EngineRefs,
  inputOffsetRef: RefObject<number>,
  setFinale: (finale: boolean) => void
) {
  const scorerRef = useRef<RunScorer | null>(null);
  const bestPaceRef = useRef<number[] | null>(null);
  const hudRef = useRef<RunHudHandle | null>(null);
  const meterRefs = useRef<Partial<Record<StemId, HTMLSpanElement | null>>>({});
  const roadRef = useRef(new RoadProgress());
  const sceneTakeRef = useRef<number>(readSceneTake());
  /** True once a run has used the scene above; the next preview deals a new one. */
  const sceneUsedRef = useRef<boolean>(false);

  /** Redraws score, stem meters and the highway's live signals from the current run. */
  const refreshRunUi = useCallback(() => {
    const scorer = scorerRef.current;
    const time = Math.max(0, stateRef.current.songTime);
    if (scorer) hudRef.current?.update(scorer, time, bestPaceRef.current);
    rendererRef.current?.setRoad(scorer ? roadRef.current.read(scorer, time) : IDLE_ROAD);
    const impacts = scorer ? roadRef.current.takeImpacts() : [];
    // The Full Band callout outranks a road level reached by the same hit.
    const fullBand = impacts.some((i) => i.kind === 'fullband');
    for (const impact of impacts) {
      rendererRef.current?.roadImpact(impact);
      if (impact.kind === 'level' && !fullBand) {
        hudRef.current?.callout(
          `${ROAD_LEVEL_NAMES[impact.level]} · road ${impact.level}/4`,
          STEM_THEMES[stateRef.current.activeStem].accent
        );
      }
    }
    for (const stem of SPATIAL_STEM_ORDER) {
      paintStemMeter(meterRefs.current[stem], scorer, stem, time);
    }
  }, [rendererRef, stateRef]);

  /** Moves on to an unplayed scene, if the current one has had its run. */
  const dealFreshScene = useCallback(() => {
    if (!sceneUsedRef.current) return;
    sceneUsedRef.current = false;
    sceneTakeRef.current += 1;
    rendererRef.current?.refreshRoadSong();
  }, [rendererRef]);

  /** Fresh scorer for a run that starts from the top. */
  const startRun = useCallback(() => {
    stateRef.current = { ...stateRef.current, inputOffsetSec: inputOffsetRef.current / 1000 };
    const { song, activeStem: stem } = stateRef.current;
    scorerRef.current = new RunScorer(song, stem);
    bestPaceRef.current = recordFor(loadRecords(), song)?.pace ?? null;
    // Play keeps the previewed scene. A restart or replay has no preview in
    // between, so it moves straight on to a new one.
    dealFreshScene();
    sceneUsedRef.current = true;
    // After the scene is dealt, so each run's growth starts from its own seed.
    roadRef.current.reset(roadPlan(song), sceneTakeRef.current);
    try {
      window.localStorage.setItem(SCENE_TAKE_KEY, String(sceneTakeRef.current + 1));
    } catch {
      // Private mode: the scene still changes, it just is not remembered.
    }
    setFinale(false);
    rendererRef.current?.refreshRoadSong();
    refreshRunUi();
    // Name tonight's sky once the HUD is up, so the change is noticed.
    const scene = stemScene(song, stem, sceneTakeRef.current);
    window.setTimeout(() => {
      if (stateRef.current.phase !== 'playing' || stateRef.current.song.id !== song.id) return;
      hudRef.current?.callout(
        `${PALETTES[stem][scene.palette].name} · ${WEATHER_NAMES[scene.weather]}`,
        STEM_THEMES[stem].accent
      );
    }, 350);
  }, [dealFreshScene, inputOffsetRef, refreshRunUi, rendererRef, setFinale, stateRef]);

  const celebrate = useCallback(
    (callout: ScoreCallout) => {
      const theme = STEM_THEMES[callout.stem];
      if (callout.kind === 'fullband') {
        hudRef.current?.callout('Full band!', '#FFD86B');
      } else if (callout.kind === 'lock') {
        hudRef.current?.callout(`${STEM_LABELS[callout.stem]} locked · +1×`, theme.accent);
      } else {
        hudRef.current?.callout(`${STEM_LABELS[callout.stem]} lock lost`, '#FF8A7C');
      }
      if (callout.kind !== 'break') rendererRef.current?.flare();
    },
    [rendererRef]
  );

  return {
    scorerRef,
    bestPaceRef,
    hudRef,
    meterRefs,
    roadRef,
    sceneTakeRef,
    refreshRunUi,
    dealFreshScene,
    startRun,
    celebrate,
  };
}

export type RunScoring = ReturnType<typeof useRunScoring>;
