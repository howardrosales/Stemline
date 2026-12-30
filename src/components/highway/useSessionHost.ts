import { useLayoutEffect } from 'react';
import { localDay } from '../../game/meta/career';
import { scrollSpeedFor } from '../../game/meta/scrollSpeed';
import { workOutRun } from '../../game/meta/runResult';
import { buildReport } from '../../game/scoring/report';
import { STEM_THEMES } from '../../game/rendering/atmosphere';
import type { EngineState } from '../../game/types';
import { commitDrillCleared } from '../../storage/records';
import { loadProgress, saveRun } from '../../storage/runs';
import type { Drill, RunOutcomeView } from '../../session/gameSession';
import type { EngineRefs } from './useEngineRefs';
import type { Feedback } from './useFeedback';
import type { LibraryStore } from './useLibraryStore';
import type { PlayerSettings } from './usePlayerSettings';
import type { Progress } from './useProgress';
import type { RunScoring } from './useRunScoring';
import type { StemUi } from './useStemUi';

interface SessionHostOptions {
  refs: EngineRefs;
  library: LibraryStore;
  progress: Progress;
  settings: PlayerSettings;
  scoring: RunScoring;
  feedback: Feedback;
  stemUi: StemUi;
}

/**
 * Gives the session what it needs to draw, score and save, and brings the rest
 * of the screen up to date whenever it publishes a change.
 *
 * Call before any hook whose effects start a transition.
 */
export function useSessionHost({
  refs,
  library,
  progress,
  settings,
  scoring,
  feedback,
  stemUi,
}: SessionHostOptions) {
  const { session, bundleRef, rendererRef, wakeRenderRef } = refs;
  const { allBundlesRef } = library;
  const { reloadRecords, setBestMissesMap, setCareer } = progress;
  const { arranged, speedAt, flowOf, setScrollSpeed, commitTierPrefs } = settings;
  const { scrollPrefsRef, tierPrefsRef, inputOffsetRef, latencySyncRef } = settings;
  const { scorerRef, hudRef, startRun, dealFreshScene, refreshRunUi } = scoring;
  const { syncStemUi, syncBodyState } = stemUi;

  /** Null for a run nobody scored. */
  const judgeRun = (ended: EngineState, finishAt: number): RunOutcomeView | null => {
    const scorer = scorerRef.current;
    if (!scorer) return null;
    scorer.finish(finishAt);
    const outcome = workOutRun({
      song: ended.song,
      report: buildReport(scorer),
      duration: finishAt,
      bundle: bundleRef.current,
      library: allBundlesRef.current,
      tierPrefs: tierPrefsRef.current,
      saved: loadProgress(),
      today: localDay(),
      now: Date.now(),
    });
    saveRun(outcome);
    if (outcome.career) setCareer(outcome.career);
    let best: RunOutcomeView['best'] = null;
    if (outcome.bestMisses) {
      const { key, ...misses } = outcome.bestMisses;
      best = misses;
      if (misses.isNewBest) setBestMissesMap((prev) => ({ ...prev, [key]: misses.best }));
    }
    if (outcome.record) reloadRecords();
    if (outcome.unlockedPrefs) commitTierPrefs(outcome.unlockedPrefs);
    rendererRef.current?.flare();
    return { result: outcome.result, best };
  };

  session.connect({
    arranged,
    scrollSpeedFor: (song) => scrollSpeedFor(scrollPrefsRef.current, song),
    speedAt,
    geometry: () => rendererRef.current?.getGeometry(),
    inputOffsetMs: () => inputOffsetRef.current,
    latencySync: () => latencySyncRef.current,
    isHidden: () => document.hidden,
    startScoring: startRun,
    dropScoring: () => {
      scorerRef.current = null;
      refreshRunUi();
    },
    dealScene: dealFreshScene,
    showEvents: feedback.showEvents,
    showStems: syncStemUi,
    // Say why the highway is about to speed up, so it never feels random.
    songAhead: (s, time) => {
      const cue = flowOf(s.song)?.cues.find((c) => c.time > s.songTime && c.time <= time);
      if (cue) hudRef.current?.callout(`${cue.label} · faster`, STEM_THEMES[s.activeStem].accent);
    },
    judgeRun,
    drillCleared: (drill: Drill) => {
      if (commitDrillCleared(drill.chart, drill)) reloadRecords();
    },
  });

  useLayoutEffect(
    () =>
      session.subscribe((change) => {
        syncStemUi();
        syncBodyState(session.state.phase);
        setScrollSpeed(session.state.scrollSpeed);
        wakeRenderRef.current();
        // A focused button must not swallow the lane keys of a run that is moving.
        if (
          change === 'launch' ||
          change === 'resume' ||
          change === 'restart' ||
          change === 'drillPass'
        ) {
          (document.activeElement as HTMLElement | null)?.blur?.();
        }
      }),
    [session, setScrollSpeed, syncBodyState, syncStemUi, wakeRenderRef]
  );
}
