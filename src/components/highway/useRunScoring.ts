import { useCallback, useRef } from 'react';
import { recordFor } from '../../game/meta/records';
import { loadRecords } from '../../storage/records';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import {
  IDLE_ROAD,
  ROAD_LEVEL_NAMES,
  RoadProgress,
  roadPlan,
} from '../../game/rendering/roadProgress';
import { songMood } from '../../game/rendering/stageModel';
import { RunScorer, ScoreCallout } from '../../game/scoring/scorer';
import { SPATIAL_STEM_ORDER, STEM_LABELS, StemId } from '../../game/types';
import { RunHudHandle, paintStemMeter } from '../RunHud';
import type { EngineRefs } from './useEngineRefs';

/**
 * The scorer for the current run and everything drawn from it: the HUD numbers,
 * stem meters, callouts and what the stage shows of the run.
 */
export function useRunScoring({ session, rendererRef }: EngineRefs) {
  const scorerRef = useRef<RunScorer | null>(null);
  const bestPaceRef = useRef<number[] | null>(null);
  const hudRef = useRef<RunHudHandle | null>(null);
  const meterRefs = useRef<Partial<Record<StemId, HTMLSpanElement | null>>>({});
  const roadRef = useRef(new RoadProgress());

  /** Redraws score, stem meters and the highway's live signals from the current run. */
  const refreshRunUi = useCallback(() => {
    const scorer = scorerRef.current;
    const time = Math.max(0, session.state.songTime);
    if (scorer) hudRef.current?.update(scorer, time, bestPaceRef.current);
    rendererRef.current?.setRoad(scorer ? roadRef.current.read(scorer, time) : IDLE_ROAD);
    const impacts = scorer ? roadRef.current.takeImpacts() : [];
    // The Full Band callout outranks a stage level reached by the same hit.
    const fullBand = impacts.some((i) => i.kind === 'fullband');
    for (const impact of impacts) {
      rendererRef.current?.roadImpact(impact);
      if (impact.kind === 'level' && !fullBand) {
        hudRef.current?.callout(
          `${ROAD_LEVEL_NAMES[impact.level]} · stage ${impact.level}/4`,
          STEM_THEMES[session.state.activeStem].accent
        );
      }
    }
    for (const stem of SPATIAL_STEM_ORDER) {
      paintStemMeter(meterRefs.current[stem], scorer, stem, time);
    }
  }, [rendererRef, session]);

  /** Fresh scorer for a run that starts from the top. */
  const startRun = useCallback(() => {
    const { song, activeStem: stem } = session.state;
    scorerRef.current = new RunScorer(song, stem);
    bestPaceRef.current = recordFor(loadRecords(), song)?.pace ?? null;
    roadRef.current.reset(roadPlan(song));
    // The song's record may have earned new gold trim since the menu preview.
    rendererRef.current?.refreshRoadSong();
    refreshRunUi();
    // Name the room once the HUD is up.
    window.setTimeout(() => {
      if (session.state.phase !== 'playing' || session.state.song.id !== song.id) return;
      hudRef.current?.callout(songMood(song).name, STEM_THEMES[stem].accent);
    }, 350);
  }, [refreshRunUi, rendererRef, session]);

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
      // A lock lights only its own zone; the full band lights the room.
      if (callout.kind === 'lock') rendererRef.current?.flare(callout.stem);
      else if (callout.kind === 'fullband') rendererRef.current?.flare();
    },
    [rendererRef]
  );

  return {
    scorerRef,
    bestPaceRef,
    hudRef,
    meterRefs,
    roadRef,
    refreshRunUi,
    startRun,
    celebrate,
  };
}

export type RunScoring = ReturnType<typeof useRunScoring>;
