import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { importStemlineBatch } from '../audio/bundleImport';
import { addActivity, removeActivity, updateActivity } from '../background/activity';
import { beforeHeavyStep, createLock, setGameplayActive } from '../background/pacing';
import { PlayableSongBundle, RealStemSongBundle, StemAudioEngine } from '../audio/stemSynth';
import { heardSongTime } from '../audio/outputLatency';
import { CHARTER_VERSION, CHART_REVISION, applyAudioCharts, measureSongBounds } from '../audio/audioCharting';
import { normalizeDrumClasses } from '../game/drumClasses';
import {
  BestMissesResult,
  deleteBestMisses,
  deleteStoredTrack,
  loadBestMissesMap,
  loadStoredTracks,
  loadUserPrefs,
  saveBestMisses,
  saveStoredTracks,
  saveUserPrefs,
  updateStoredSong,
} from '../audio/trackLibraryStorage';
import {
  chartSignature,
  commitRun,
  commitDrillCleared,
  deleteRecord,
  loadRecords,
  migrateRecordChart,
  recordFor,
  recordKey,
  RecordsMap,
} from '../audio/runRecords';
import {
  TierPrefs,
  applyUnlock,
  chooseTier,
  forgetSongTier,
  loadTierPrefs,
  playTier,
  saveTierPrefs,
  unlockedTier,
} from '../audio/tierPrefs';
import { flowAt, flowFor } from '../game/flow';
import { Tier } from '../game/tiers';
import { bundleArrangements } from '../game/tierEvents';
import { PALETTES, WEATHER_NAMES, stemScene } from '../game/rendering/sceneMood';
import { BOUNDS_VERSION, finishTime } from '../game/songBounds';
import { Finale } from './Finale';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import {
  IDLE_ROAD,
  ROAD_LEVEL_NAMES,
  RoadProgress,
  roadPlan,
} from '../game/rendering/roadProgress';
import { buildRoadSong } from '../game/rendering/roadStyle';
import { buildReport } from '../game/scoring/report';
import { RunScorer, ScoreCallout } from '../game/scoring/scorer';
import { BackendFilesModal } from './BackendFilesModal';
import { ResultsScreen, RunResult } from './ResultsScreen';
import { RunHudHandle, paintStemMeter } from './RunHud';
import { ImportOutcome, MenuTab, SongMenu } from './SongMenu';
import { SongStatsModal } from './SongStatsModal';
import { TierPicker } from './TierPicker';
import { PlayerChip, PlayerSheet } from './PlayerCard';
import { DrillCleared, DrillView } from './PracticeHud';
import {
  Career,
  applyRun,
  loadCareer,
  localDay,
  saveCareer,
  withSetlist,
} from '../game/meta/career';
import { gradeRun, nextTarget, typicalTargets } from '../game/meta/grade';
import {
  DRILL_LEAD_SEC,
  DRILL_RATES,
  DRILL_START_RATE,
  judgePass,
  DrillSpot,
  drillRange,
  drillSong,
  weakSpot,
} from '../game/meta/practice';
import {
  ScrollPrefs,
  chooseSpeed,
  defaultScrollSpeed,
  forgetSongSpeed,
  loadScrollPrefs,
  saveScrollPrefs,
  scrollSpeedFor,
} from '../audio/scrollPrefs';
import { DEMO_SONGS } from '../game/demoSongs';
import {
  COUNTDOWN_SECONDS,
  advancePlayback,
  clearAllPressedLanes,
  createInitialState,
  finalizeSongEnd,
  getStartLeadInSec,
  handleLanePress,
  handleLaneRelease,
  setLanePressed,
  hasVisibleNotesForCountdown,
  resetSongRuntime,
  setLaneCount as applyLaneCount,
  setScrollSpeed as applyScrollSpeed,
  shouldStartWithCountdown,
  switchStem as applySwitchStem,
} from '../game/engine';
import { makeTwoThumbPlayable } from '../game/twoThumbs';
import { HighwayRenderer } from '../game/renderer';
import {
  EngineFeedbackEvent,
  EngineState,
  GamePhase,
  LaneCount,
  SPATIAL_STEM_ORDER,
  STEM_LABELS,
  StemId,
} from '../game/types';
import { CountdownOverlay, PausedOverlay } from './highway/GameOverlays';
import { GameHud } from './highway/GameHud';
import { SettingsModal } from './highway/SettingsModal';
import { useKeyboardControls } from './highway/useKeyboardControls';
import {
  Drill,
  END_FADE_SEC,
  MENU_EXIT_MS,
  SCENE_TAKE_KEY,
  formatClock,
  ratingOf,
  readSceneTake,
  setlistSongs,
} from './highway/helpers';

export function HighwayGame() {
  const initialPrefs = useMemo(() => loadUserPrefs(), []);
  const initialBundle = useMemo<PlayableSongBundle>(() => {
    if (initialPrefs.lastSongId) {
      const demo = DEMO_SONGS.find((b) => b.song.id === initialPrefs.lastSongId);
      if (demo) return demo;
    }
    return DEMO_SONGS[0];
  }, [initialPrefs.lastSongId]);

  const mountRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<HighwayRenderer | null>(null);
  const audioRef = useRef<StemAudioEngine | null>(null);
  const initialScrollPrefs = useMemo(() => loadScrollPrefs(), []);
  const scrollPrefsRef = useRef<ScrollPrefs>(initialScrollPrefs);
  const initialTierPrefs = useMemo(() => loadTierPrefs(loadRecords()), []);
  const tierPrefsRef = useRef<TierPrefs>(initialTierPrefs);
  const [tierPrefs, setTierPrefsState] = useState<TierPrefs>(initialTierPrefs);
  /** The chart of `bundle` at the tier the player picked. */
  const arranged = useCallback((bundle: PlayableSongBundle) => {
    const prefs = tierPrefsRef.current;
    const id = bundle.song.id;
    // Most songs are on Standard: nothing to work out.
    if (Math.min(prefs.chosen[id] ?? 1, unlockedTier(prefs, id)) <= 1) return bundle.song;
    const { songs, available } = bundleArrangements(bundle);
    return songs[playTier(prefs, id, available)] ?? bundle.song;
  }, []);
  const commitTierPrefs = useCallback((next: TierPrefs) => {
    tierPrefsRef.current = next;
    setTierPrefsState(next);
    saveTierPrefs(next);
  }, []);
  const stateRef = useRef<EngineState>(
    createInitialState(
      arranged(initialBundle),
      initialPrefs.laneCount,
      scrollSpeedFor(initialScrollPrefs, initialBundle.song)
    )
  );
  const bundleRef = useRef<PlayableSongBundle>(initialBundle);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activePointersRef = useRef<Map<number, number>>(new Map()); // pointerId -> lane
  const timeDisplayRef = useRef<HTMLSpanElement | null>(null);
  const wakeRenderRef = useRef<() => void>(() => {});
  const decodeSeqRef = useRef<number>(0);
  // Seconds left on a 3-2-1 (start or resume). While above 0 the chart and audio are
  // held and only the venue animates.
  const countdownRef = useRef<number>(0);
  const roadRef = useRef(new RoadProgress());
  const sceneTakeRef = useRef<number>(readSceneTake());
  /** True once a run has used the scene above; the next preview deals a new one. */
  const sceneUsedRef = useRef<boolean>(false);
  /** True for the short "song complete" beat before the summary. */
  const [finale, setFinale] = useState<boolean>(false);
  const finaleRef = useRef<boolean>(false);
  finaleRef.current = finale;

  // Discrete React UI snapshot (never updated inside 60Hz loop)
  const [phase, setPhase] = useState<GamePhase>('title');
  const [importedBundles, setImportedBundles] = useState<RealStemSongBundle[]>([]);
  const [libraryReady, setLibraryReady] = useState<boolean>(false);
  const [bundleLoading, setBundleLoading] = useState<boolean>(false);
  const [decodingId, setDecodingId] = useState<string | null>(null);
  const [decodingTitle, setDecodingTitle] = useState<string | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);

  const [songId, setSongId] = useState<string>(initialBundle.song.id);
  const [activeStem, setActiveStem] = useState<StemId>(stateRef.current.activeStem);
  const [availableStems, setAvailableStems] = useState<StemId[]>(stateRef.current.availableStems);
  const [duckedMap, setDuckedMap] = useState<Record<StemId, boolean>>({
    drums: false,
    bass: false,
    guitar: false,
    piano: false,
    other: false,
  });
  const [laneCount, setLaneCountState] = useState<LaneCount>(initialPrefs.laneCount);
  const [scrollSpeed, setScrollSpeedState] = useState<number>(stateRef.current.scrollSpeed);
  const [scrollPrefs, setScrollPrefsState] = useState<ScrollPrefs>(initialScrollPrefs);
  const [statsSongId, setStatsSongId] = useState<string | null>(null);
  const statsOpenRef = useRef<boolean>(false);
  statsOpenRef.current = statsSongId !== null;
  const [muted, setMuted] = useState<boolean>(false);
  const [previewPaused, setPreviewPaused] = useState<boolean>(false);
  const [countdownDisplay, setCountdownDisplay] = useState<number | null>(null);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [records, setRecords] = useState<RecordsMap>(() => loadRecords());
  const [inputOffsetMs, setInputOffsetMs] = useState<number>(initialPrefs.inputOffsetMs ?? 0);
  const [venueMotion, setVenueMotion] = useState<boolean>(
    () =>
      initialPrefs.venueMotion ??
      !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
  const inputOffsetRef = useRef<number>(inputOffsetMs);
  // Players who already dialled in an offset keep their feel; everyone else gets
  // the automatic correction. Decided once, then remembered.
  const [latencySync, setLatencySync] = useState<boolean>(
    () => initialPrefs.latencySync ?? !initialPrefs.inputOffsetMs
  );
  const latencySyncRef = useRef<boolean>(latencySync);
  /** True while the song position waits for the sound to reach the speaker. */
  const clockHeldRef = useRef<boolean>(false);
  useEffect(() => {
    saveUserPrefs({ latencySync: latencySyncRef.current });
  }, []);
  const venueMotionRef = useRef<boolean>(venueMotion);
  const [sectionFlow, setSectionFlow] = useState<boolean>(
    () =>
      initialPrefs.sectionFlow ??
      !(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  );
  const sectionFlowRef = useRef<boolean>(sectionFlow);
  const flowOf = useCallback(
    (song: EngineState['song']) => (sectionFlowRef.current ? flowFor(song) : null),
    []
  );
  /** Scroll speed as it is drawn at `time`: the player's speed times the section flow. */
  const speedAt = useCallback(
    (s: EngineState, time: number) => s.scrollSpeed * flowAt(flowOf(s.song), time),
    [flowOf]
  );
  const scorerRef = useRef<RunScorer | null>(null);
  const bestPaceRef = useRef<number[] | null>(null);
  const hudRef = useRef<RunHudHandle | null>(null);
  const meterRefs = useRef<Partial<Record<StemId, HTMLSpanElement | null>>>({});
  const [summaryBest, setSummaryBest] = useState<BestMissesResult | null>(null);
  const [bestMissesMap, setBestMissesMap] = useState<Record<string, number>>(() =>
    loadBestMissesMap()
  );
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [showBackendFiles, setShowBackendFiles] = useState<boolean>(false);
  const [menuTab, setMenuTab] = useState<MenuTab>('mine');
  const [career, setCareer] = useState<Career>(() => loadCareer());
  const [playerOpen, setPlayerOpen] = useState<boolean>(false);
  const playerOpenRef = useRef<boolean>(false);
  playerOpenRef.current = playerOpen;
  const drillRef = useRef<Drill | null>(null);
  const [drillView, setDrillView] = useState<DrillView | null>(null);
  const finishPassRef = useRef<() => void>(() => {});

  const lastUiSyncRef = useRef<{
    activeStem: StemId | null;
    availKey: string;
    duckMask: number;
  }>({ activeStem: null, availKey: '', duckMask: -1 });
  const previewPausedRef = useRef<boolean>(false);
  previewPausedRef.current = previewPaused;
  const settingsOpenRef = useRef<boolean>(false);
  settingsOpenRef.current = settingsOpen;
  const resumeAfterSettingsRef = useRef<boolean>(false);
  const showBackendFilesRef = useRef<boolean>(false);
  showBackendFilesRef.current = showBackendFiles;
  const previewDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Drops a preview decode that is still waiting out its debounce. */
  const cancelPreviewDecode = useCallback(() => {
    if (previewDebounceTimerRef.current) {
      clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = null;
    }
  }, []);

  // Imports run one after another, behind whatever the player is doing.
  const importLock = useMemo(() => createLock(), []);
  /** Counts the player's own picks, so a finished import never overrides one. */
  const selectionTickRef = useRef<number>(0);
  /** Resolves once saved tracks are known; duplicates are judged against them. */
  const savedLoaded = useMemo(() => {
    let resolve = () => {};
    const promise = new Promise<void>((done) => {
      resolve = done;
      // Storage that never answers must not block imports for good.
      setTimeout(done, 5000);
    });
    return { promise, resolve };
  }, []);

  // Saved user tracks come first so uploaded music is immediately at hand
  const allBundles = useMemo<PlayableSongBundle[]>(
    () => [...importedBundles, ...DEMO_SONGS],
    [importedBundles]
  );
  const allBundlesRef = useRef<PlayableSongBundle[]>(allBundles);
  allBundlesRef.current = allBundles;

  const syncBodyState = useCallback((nextPhase: GamePhase) => {
    document.body.dataset.state = nextPhase;
    document.body.dataset.stem = stateRef.current.activeStem;
    document.body.dataset.ducked = String(stateRef.current.stems[stateRef.current.activeStem].ducked);
  }, []);

  const syncStemUi = useCallback(() => {
    const s = stateRef.current;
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
      document.body.dataset.ducked = String(s.stems[s.activeStem].ducked);
    } else if (document.body.dataset.ducked !== String(s.stems[s.activeStem].ducked)) {
      document.body.dataset.ducked = String(s.stems[s.activeStem].ducked);
    }
  }, []);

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
  }, []);

  /** Moves on to an unplayed scene, if the current one has had its run. */
  const dealFreshScene = useCallback(() => {
    if (!sceneUsedRef.current) return;
    sceneUsedRef.current = false;
    sceneTakeRef.current += 1;
    rendererRef.current?.refreshRoadSong();
  }, []);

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
  }, [dealFreshScene, refreshRunUi]);

  const celebrate = useCallback((callout: ScoreCallout) => {
    const theme = STEM_THEMES[callout.stem];
    if (callout.kind === 'fullband') {
      hudRef.current?.callout('Full band!', '#FFD86B');
    } else if (callout.kind === 'lock') {
      hudRef.current?.callout(`${STEM_LABELS[callout.stem]} locked · +1×`, theme.accent);
    } else {
      hudRef.current?.callout(`${STEM_LABELS[callout.stem]} lock lost`, '#FF8A7C');
    }
    if (callout.kind !== 'break') rendererRef.current?.flare();
  }, []);

  /** Tap time straight from the audio clock, not the last animation frame. */
  const outputLagSec = useCallback(
    () => (latencySyncRef.current ? (audioRef.current?.getOutputLagSec() ?? 0) : 0),
    []
  );

  /** `eventMs` is when the finger or key moved, which can be before the handler runs. */
  const liveSongTime = useCallback(
    (s: EngineState, eventMs: number) => {
      const audio = audioRef.current;
      if (s.songTime < 0 || countdownRef.current > 0 || !audio) return s.songTime;
      const now = heardSongTime(s.songTime, audio.getSongTime(), outputLagSec());
      const live = now > s.songTime && now - s.songTime < 0.1 ? now : s.songTime;
      const waited = (performance.now() - eventMs) / 1000;
      // Ignore timestamps from another time base.
      if (!(waited > 0 && waited < 0.1) || clockHeldRef.current) return live;
      return live - waited * (drillRef.current?.view.rate ?? 1);
    },
    [outputLagSec]
  );

  const applyFeedbackEffects = useCallback(
    (events: EngineFeedbackEvent[], flushNow = false) => {
      const audio = audioRef.current;
      const renderer = rendererRef.current;
      const s = stateRef.current;
      let duckDirty = false;
      let hasDelta = false;

      if (renderer) {
        for (let i = 0; i < events.length; i++) {
          const ev = events[i];
          if (ev.changedNotes && ev.changedNotes.length > 0) {
            hasDelta = true;
          }
        }
        if (flushNow || hasDelta) {
          const rate =
            s.phase === 'playing' && countdownRef.current <= 0 && !clockHeldRef.current
              ? (drillRef.current?.view.rate ?? 1)
              : 0;
          renderer.flushSnapshot(s, rate);
        }
      }

      const drill = drillRef.current;
      if (drill) {
        for (const ev of events) {
          if (ev.type === 'hit' || ev.type === 'hold_start') drill.hits += 1;
          else if (ev.type === 'miss' && !ev.stale) drill.misses += 1;
          // Warming up before the first note is not a mistake.
          else if (ev.type === 'empty_tap' && ev.overstrum && ev.songTime >= drill.section.start + 0.3) {
            drill.strays += 1;
          }
        }
      }
      const callouts = scorerRef.current?.apply(events) ?? [];
      for (const callout of callouts) celebrate(callout);
      if (events.length > 0) {
        roadRef.current.apply(events);
        refreshRunUi();
      }

      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type === 'miss' && !ev.stale) renderer?.showTimingFeedback(ev.timingDelta ?? 0, true);
        if (ev.type === 'switch' && (s.phase === 'playing' || s.phase === 'paused')) {
          hudRef.current?.callout(STEM_THEMES[ev.stem].venue, STEM_THEMES[ev.stem].accent);
        }
        if (ev.type === 'hit' || ev.type === 'hold_start' || ev.type === 'hold_complete') {
          if (renderer) {
            for (const lane of ev.lanes) {
              renderer.spawnHitBurst(lane, s.laneCount, ev.chord);
            }
            if ((ev.type === 'hit' || ev.type === 'hold_start') && ev.timingDelta !== undefined) {
              renderer.showTimingFeedback(ev.timingDelta, false);
            }
          }
          // No sound of its own on a hit: as in Guitar Hero, hearing your part is the reward.
          duckDirty = true;
        } else if (ev.type === 'miss' || ev.type === 'hold_fail') {
          duckDirty = true;
        } else if (ev.type === 'empty_tap' && ev.overstrum) {
          audio?.playOverstrum();
          duckDirty = true;
        } else if (ev.type === 'switch') {
          audio?.setActiveStem(ev.stem);
          duckDirty = true;
        }
      }

      if (duckDirty) {
        // The mix always mirrors engine state: cut on a mistake, back on the next hit.
        for (const stem of SPATIAL_STEM_ORDER) {
          audio?.setStemMuted(stem, s.stems[stem].ducked);
        }
        syncStemUi();
      }
    },
    [celebrate, refreshRunUi, syncStemUi]
  );

  const pauseGame = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== 'playing') return;
    countdownRef.current = 0;
    audioRef.current?.pause();
    const cleared = clearAllPressedLanes({ ...s, phase: 'paused' });
    activePointersRef.current.clear();
    stateRef.current = cleared;
    setCountdownDisplay(null);
    setPhase('paused');
    syncBodyState('paused');
    wakeRenderRef.current();
  }, [syncBodyState]);

  const resumeGame = useCallback(() => {
    const s = stateRef.current;
    if (s.phase !== 'paused') return;
    stateRef.current = { ...s, phase: 'playing' };
    setPhase('playing');
    if (s.songTime < 0) {
      // Paused before the music began.
      countdownRef.current = COUNTDOWN_SECONDS;
      setCountdownDisplay(COUNTDOWN_SECONDS);
      audioRef.current?.ensureContext();
    } else {
      const geom = rendererRef.current?.getGeometry();
      const needsResumeCd = hasVisibleNotesForCountdown(
        s.song,
        s.activeStem,
        s.songTime,
        speedAt(s, s.songTime),
        s.stems[s.activeStem].noteStatus,
        geom?.perspectiveRatio,
        geom?.lookaheadScale
      );
      if (needsResumeCd) {
        countdownRef.current = COUNTDOWN_SECONDS;
        setCountdownDisplay(COUNTDOWN_SECONDS);
        audioRef.current?.ensureContext();
      } else {
        countdownRef.current = 0;
        setCountdownDisplay(null);
        audioRef.current?.start(s.songTime);
      }
    }
    syncBodyState('playing');
    wakeRenderRef.current();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, [syncBodyState]);

  const togglePauseResume = useCallback(() => {
    const s = stateRef.current;
    if (s.phase === 'playing') {
      pauseGame();
    } else if (s.phase === 'paused') {
      resumeGame();
    }
  }, [pauseGame, resumeGame]);

  /** Starts (or restarts) one loop of the drill on a fresh copy of the section. */
  const beginPass = useCallback(() => {
    const drill = drillRef.current;
    const audio = audioRef.current;
    if (!drill || !audio) return;
    const rate = drill.view.rate;
    const fresh = createInitialState(
      drill.song,
      stateRef.current.laneCount,
      scrollSpeedFor(scrollPrefsRef.current, drill.full.song)
    );
    const { stem } = drill;
    const startTime = drill.section.start - DRILL_LEAD_SEC * rate;
    drill.hits = 0;
    drill.misses = 0;
    drill.strays = 0;
    countdownRef.current = 0;
    activePointersRef.current.clear();
    scorerRef.current = null;
    stateRef.current = {
      ...fresh,
      phase: 'playing',
      activeStem: stem,
      muted: stateRef.current.muted,
      songTime: startTime,
      // The calibration is real time; the drill clock runs slower.
      inputOffsetSec: (inputOffsetRef.current / 1000) * rate,
    };
    audio.pause();
    audio.restart();
    audio.setRate(rate);
    audio.setFocusMix(true, stem);
    // Before 0:00 the game loop counts the lead-in and then starts the audio.
    if (startTime >= 0) audio.start(startTime);
    setCountdownDisplay(null);
    setPhase('playing');
    refreshRunUi();
    syncStemUi();
    syncBodyState('playing');
    wakeRenderRef.current();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, [refreshRunUi, syncBodyState, syncStemUi]);

  const finishPass = useCallback(() => {
    const drill = drillRef.current;
    if (!drill) return;
    const result = judgePass(drill.view.rate, drill.hits, drill.misses, drill.strays);
    drill.view = {
      ...drill.view,
      rate: result.rate,
      pass: drill.view.pass + 1,
      last: result,
      done: result.cleared,
    };
    setDrillView(drill.view);
    if (!result.cleared) {
      beginPass();
      return;
    }
    audioRef.current?.pause();
    activePointersRef.current.clear();
    stateRef.current = clearAllPressedLanes({ ...stateRef.current, phase: 'paused' });
    setPhase('paused');
    syncBodyState('paused');
    if (commitDrillCleared(drill.chart, drill)) setRecords(loadRecords());
  }, [beginPass, syncBodyState]);
  finishPassRef.current = finishPass;

  const changeDrillSpeed = useCallback(
    (step: 1 | -1) => {
      const drill = drillRef.current;
      if (!drill) return;
      const rate = DRILL_RATES[DRILL_RATES.indexOf(drill.view.rate) + step];
      if (rate === undefined) return;
      drill.view = { ...drill.view, rate, done: false };
      setDrillView(drill.view);
      beginPass();
    },
    [beginPass]
  );

  const restartDrill = useCallback(() => {
    const drill = drillRef.current;
    if (!drill) return;
    drill.view = { ...drill.view, done: false };
    setDrillView(drill.view);
    beginPass();
  }, [beginPass]);

  const endDrill = useCallback(() => {
    drillRef.current = null;
    setDrillView(null);
    audioRef.current?.setRate(1);
  }, []);

  const restartGame = useCallback(() => {
    if (drillRef.current) {
      restartDrill();
      return;
    }
    countdownRef.current = 0;
    audioRef.current?.restart();
    const base = resetSongRuntime(stateRef.current);
    const geom = rendererRef.current?.getGeometry();
    const useCountdown = shouldStartWithCountdown(
      base.song,
      base.activeStem,
      speedAt(base, 0),
      geom?.perspectiveRatio,
      geom?.lookaheadScale
    );
    const startTime = useCountdown ? 0 - getStartLeadInSec(base.song) : 0;
    countdownRef.current = useCountdown ? COUNTDOWN_SECONDS : 0;
    const next = { ...base, phase: 'playing' as const, songTime: startTime };
    activePointersRef.current.clear();
    stateRef.current = next;
    startRun();
    setSettingsOpen(false);
    setRunResult(null);
    setSummaryBest(null);
    resumeAfterSettingsRef.current = false;
    setPhase('playing');
    setCountdownDisplay(useCountdown ? COUNTDOWN_SECONDS : null);
    if (useCountdown) {
      audioRef.current?.ensureContext();
      audioRef.current?.setFocusMix(true, next.activeStem);
    } else {
      audioRef.current?.setFocusMix(true, next.activeStem);
      audioRef.current?.start(0);
    }
    syncStemUi();
    syncBodyState('playing');
    wakeRenderRef.current();
    (document.activeElement as HTMLElement | null)?.blur?.();
  }, [restartDrill, startRun, syncBodyState, syncStemUi]);

  const selectAndPreviewBundle = useCallback(
    async (bundle: PlayableSongBundle, fromGesture = true) => {
      cancelPreviewDecode();

      const seq = ++decodeSeqRef.current;
      countdownRef.current = 0;
      endDrill();
      previewPausedRef.current = false;
      setPreviewPaused(false);
      bundleRef.current = bundle;
      setSongId(bundle.song.id);
      saveUserPrefs({ lastSongId: bundle.song.id });
      setBundleError(null);
      setDecodingId(null);
      setDecodingTitle(null);
      setBundleLoading(false);
      activePointersRef.current.clear();

      const next = createInitialState(
        arranged(bundle),
        stateRef.current.laneCount,
        scrollSpeedFor(scrollPrefsRef.current, bundle.song)
      );
      next.muted = stateRef.current.muted;
      next.phase = 'title';
      stateRef.current = next;
      dealFreshScene();
      setScrollSpeedState(next.scrollSpeed);
      scorerRef.current = null;
      refreshRunUi();
      setFinale(false);
      setRunResult(null);
      setSummaryBest(null);
      setCountdownDisplay(null);
      syncStemUi();
      syncBodyState('title');
      wakeRenderRef.current();

      const audio = audioRef.current;
      if (!audio) return;

      audio.pause();
      audio.load(bundle);
      audio.setFocusMix(false, next.activeStem);
      if (fromGesture) {
        audio.unlockFromGesture();
      }

      const needsDecode =
        'audioBuffers' in bundle &&
        (Object.keys(bundle.audioBuffers).length > 0 || Boolean(bundle.backingAudio));

      if (!needsDecode || audio.isBundleReady(bundle)) {
        setDecodingId(null);
        setDecodingTitle(null);
        if (stateRef.current.phase === 'title' && !previewPausedRef.current) {
          audio.start(0);
        }
        return;
      }

      // Debounce the heavy audio stem decode so rapidly navigating tracks remains instant and lightweight
      previewDebounceTimerRef.current = setTimeout(async () => {
        previewDebounceTimerRef.current = null;
        if (seq !== decodeSeqRef.current) return;

        setDecodingId(bundle.song.id);
        setDecodingTitle(bundle.song.title);
        try {
          await audio.decodeRealStems(bundle);
        } catch {
          if (seq === decodeSeqRef.current) {
            setDecodingId(null);
            setDecodingTitle(null);
            setBundleError('Loaded track, but audio stems could not be decoded.');
          }
          return;
        }

        if (seq !== decodeSeqRef.current) return;
        setDecodingId(null);
        setDecodingTitle(null);

        if (stateRef.current.phase === 'title' && !previewPausedRef.current) {
          audio.start(0);
        }
      }, 250);
    },
    [cancelPreviewDecode, dealFreshScene, endDrill, refreshRunUi, syncBodyState, syncStemUi]
  );

  const handlePreviewIconClick = useCallback(
    (e: React.MouseEvent, bundle: PlayableSongBundle) => {
      e.stopPropagation();
      selectionTickRef.current += 1;
      const audio = audioRef.current;
      if (bundleRef.current.song.id !== bundle.song.id) {
        void selectAndPreviewBundle(bundle, true);
        return;
      }

      if (!previewPausedRef.current && !stateRef.current.muted) {
        previewPausedRef.current = true;
        setPreviewPaused(true);
        audio?.pause();
      } else {
        previewPausedRef.current = false;
        setPreviewPaused(false);
        if (stateRef.current.muted) {
          stateRef.current = { ...stateRef.current, muted: false };
          setMuted(false);
          audio?.setMuted(false);
        }
        if (audio) {
          audio.unlockFromGesture();
          audio.pause();
          audio.restart();
          audio.start(0);
        }
      }
    },
    [selectAndPreviewBundle]
  );

  const handleRowSelectClick = useCallback(
    (bundle: PlayableSongBundle) => {
      selectionTickRef.current += 1;
      if (bundleRef.current.song.id === bundle.song.id) {
        return;
      }
      void selectAndPreviewBundle(bundle, true);
    },
    [selectAndPreviewBundle]
  );

  const goToMenu = useCallback(() => {
    cancelPreviewDecode();
    decodeSeqRef.current += 1;
    countdownRef.current = 0;
    endDrill();
    previewPausedRef.current = false;
    setPreviewPaused(false);
    activePointersRef.current.clear();
    const next = createInitialState(
      arranged(bundleRef.current),
      stateRef.current.laneCount,
      scrollSpeedFor(scrollPrefsRef.current, bundleRef.current.song)
    );
    next.muted = stateRef.current.muted;
    stateRef.current = next;
    dealFreshScene();
    setScrollSpeedState(next.scrollSpeed);
    scorerRef.current = null;
    refreshRunUi();
    setFinale(false);
    setSettingsOpen(false);
    setRunResult(null);
    setSummaryBest(null);
    resumeAfterSettingsRef.current = false;
    setDecodingId(null);
    setDecodingTitle(null);
    setBundleLoading(false);
    setPhase('title');
    setCountdownDisplay(null);
    syncStemUi();
    syncBodyState('title');
    wakeRenderRef.current();

    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.restart();
      audio.setFocusMix(false, next.activeStem);
      audio.start(0);
    }
  }, [cancelPreviewDecode, dealFreshScene, endDrill, refreshRunUi, syncBodyState, syncStemUi]);

  /**
   * Launches the playable chart for `bundle`. Reuses already-decoded menu preview
   * buffers when available so hitting Play is instantaneous.
   */
  const playBundle = useCallback(
    async (requested: PlayableSongBundle, request?: DrillSpot) => {
      // A saved track may have been re-charted since this button's bundle was captured.
      const bundle =
        allBundlesRef.current.find((b) => b.song.id === requested.song.id) ?? requested;
      cancelPreviewDecode();
      const seq = ++decodeSeqRef.current;
      countdownRef.current = 0;
      endDrill();
      selectionTickRef.current += 1;
      bundleRef.current = bundle;
      setSongId(bundle.song.id);
      saveUserPrefs({ lastSongId: bundle.song.id });
      setBundleError(null);
      setSettingsOpen(false);
      resumeAfterSettingsRef.current = false;
      activePointersRef.current.clear();

      const audio = audioRef.current;
      const alreadyReady = audio?.isBundleReady(bundle) ?? false;

      const base = createInitialState(
        arranged(bundle),
        stateRef.current.laneCount,
        scrollSpeedFor(scrollPrefsRef.current, bundle.song)
      );
      base.muted = stateRef.current.muted;
      setScrollSpeedState(base.scrollSpeed);

      if (audio) {
        // Always load: Play can be pressed on a song that was never previewed, while
        // the engine still holds whichever song was previewed last.
        audio.pause();
        audio.load(bundle);
        audio.unlockFromGesture();

        const needsDecode =
          !alreadyReady &&
          'audioBuffers' in bundle &&
          (Object.keys(bundle.audioBuffers).length > 0 || Boolean(bundle.backingAudio));

        if (needsDecode) {
          stateRef.current = { ...base, phase: 'title' };
          setCountdownDisplay(null);
          syncStemUi();
          setBundleLoading(true);
          setDecodingId(bundle.song.id);
          setDecodingTitle(bundle.song.title);
          try {
            await audio.decodeRealStems(bundle);
          } catch {
            if (seq === decodeSeqRef.current) {
              setBundleError('Loaded track, but audio stems could not be decoded.');
              setDecodingId(null);
              setDecodingTitle(null);
              setBundleLoading(false);
            }
            return;
          }
          if (seq !== decodeSeqRef.current) return;
          setDecodingId(null);
          setDecodingTitle(null);
          setBundleLoading(false);
        }
      }

      if (request) {
        previewPausedRef.current = false;
        setPreviewPaused(false);
        setRunResult(null);
        setSummaryBest(null);
        setFinale(false);
        const chart = arranged(bundle);
        const { stem } = request;
        const section = drillRange(chart, request.section, stem);
        drillRef.current = {
          stem,
          section,
          full: bundle,
          chart,
          song: drillSong(chart, section, stem),
          hits: 0,
          misses: 0,
          strays: 0,
          view: { stem, label: section.label, rate: DRILL_START_RATE, pass: 1, last: null, done: false },
        };
        setDrillView(drillRef.current.view);
        stateRef.current = { ...base, phase: 'title' };
        beginPass();
        return;
      }

      const geom = rendererRef.current?.getGeometry();
      const useCountdown = shouldStartWithCountdown(
        base.song,
        base.activeStem,
        speedAt(base, 0),
        geom?.perspectiveRatio,
        geom?.lookaheadScale
      );
      const startTime = useCountdown ? 0 - getStartLeadInSec(base.song) : 0;
      countdownRef.current = useCountdown ? COUNTDOWN_SECONDS : 0;
      previewPausedRef.current = false;
      setPreviewPaused(false);
      setRunResult(null);
      setSummaryBest(null);
      stateRef.current = { ...base, phase: 'playing', songTime: startTime };
      // Returning to the tab mid-decode can restart the preview; silence it first.
      audio?.pause();
      startRun();
      setPhase('playing');
      setCountdownDisplay(useCountdown ? COUNTDOWN_SECONDS : null);
      if (useCountdown) {
        audioRef.current?.ensureContext();
        audioRef.current?.setFocusMix(true, base.activeStem);
      } else {
        audioRef.current?.setFocusMix(true, base.activeStem);
        audioRef.current?.start(0);
      }
      syncStemUi();
      syncBodyState('playing');
      wakeRenderRef.current();
      (document.activeElement as HTMLElement | null)?.blur?.();
    },
    [beginPass, cancelPreviewDecode, endDrill, startRun, syncBodyState, syncStemUi]
  );

  const openSettings = useCallback(() => {
    const wasPlaying = stateRef.current.phase === 'playing';
    resumeAfterSettingsRef.current = wasPlaying;
    if (wasPlaying) {
      pauseGame();
    }
    setSettingsOpen(true);
  }, [pauseGame]);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    if (resumeAfterSettingsRef.current && stateRef.current.phase === 'paused') {
      resumeAfterSettingsRef.current = false;
      resumeGame();
    } else {
      resumeAfterSettingsRef.current = false;
    }
  }, [resumeGame]);

  const handleTriggerImport = useCallback(() => {
    setBundleError(null);
    fileInputRef.current?.click();
  }, []);

  /**
   * Adds songs in the background. Nothing here blocks the menu or a run; the
   * new track is only previewed if the player is still idle on the menu.
   */
  const processImportedFiles = useCallback(
    (fileList: FileList | File[]): Promise<ImportOutcome> => {
      // Copied now: the picker's list empties when the input is reset.
      const files = Array.from(fileList);
      if (files.length === 0) return Promise.resolve({ ok: false, message: 'No file selected.' });

      const tick = selectionTickRef.current;
      let cancelled = false;
      const task = addActivity({
        kind: 'import',
        title: files.length === 1 ? files[0].name : `${files.length} files`,
        detail: 'Waiting to be added',
        state: 'waiting',
        progress: null,
        action: {
          label: 'Cancel',
          run: () => {
            cancelled = true;
            removeActivity(task);
          },
        },
      });

      return importLock(async (): Promise<ImportOutcome> => {
        await savedLoaded.promise;
        if (cancelled) return { ok: false, message: 'Cancelled.' };
        updateActivity(task, { state: 'running', detail: 'Reading…', action: undefined });

        try {
          const { bundles, failed, duplicates } = await importStemlineBatch(
            files,
            stateRef.current.laneCount,
            ({ phase: step, current, total, currentTitle }) => {
              if (step === 'done') return;
              const verb = step === 'reading' ? 'Reading' : 'Charting';
              updateActivity(task, {
                title: currentTitle,
                detail: total > 1 ? `${verb} ${current} of ${total}` : `${verb}…`,
                progress: total > 1 && step === 'charting' ? (current - 1) / total : null,
              });
            },
            { existingTitles: importedRef.current.map((b) => b.song.title) }
          );

          const skipped =
            duplicates.length > 0
              ? `${duplicates.length} ${duplicates.length === 1 ? 'duplicate' : 'duplicates'}`
              : '';

          if (bundles.length === 0) {
            const parts: string[] = [];
            if (skipped) parts.push(`Skipped ${skipped}`);
            if (failed.length > 0) parts.push(`${failed.length} failed`);
            const message = parts.join(' · ') || 'No new tracks to add';
            updateActivity(task, { state: failed.length ? 'error' : 'done', detail: message, progress: null });
            return { ok: false, message };
          }

          updateActivity(task, { detail: 'Saving…', progress: null });
          await beforeHeavyStep();
          let storageFull = false;
          try {
            await saveStoredTracks(bundles);
          } catch {
            storageFull = true;
          }

          const nextImported = [...bundles, ...importedRef.current];
          importedRef.current = nextImported;
          setImportedBundles(nextImported);

          const parts = [`Saved ${bundles.length} ${bundles.length === 1 ? 'track' : 'tracks'}`];
          if (skipped) parts.push(`${skipped} skipped`);
          if (failed.length > 0) parts.push(`${failed.length} skipped`);
          const message = parts.join(' · ');

          // Select the newly uploaded track and preview it in the menu background,
          // unless the player has moved on to something else meanwhile.
          const idle =
            selectionTickRef.current === tick &&
            stateRef.current.phase === 'title' &&
            !settingsOpenRef.current &&
            !statsOpenRef.current &&
            !playerOpenRef.current &&
            !document.hidden;
          const added = bundles[0];
          updateActivity(task, {
            title: bundles.length === 1 ? added.song.title : `${bundles.length} tracks`,
            detail: storageFull ? 'Ready for this session, but browser storage is full.' : message,
            state: storageFull ? 'error' : 'done',
            progress: null,
            action: idle
              ? undefined
              : {
                  label: 'Preview',
                  run: () => {
                    const current = importedRef.current.find((b) => b.song.id === added.song.id);
                    removeActivity(task);
                    if (!current) return;
                    selectionTickRef.current += 1;
                    setMenuTab('mine');
                    void selectAndPreviewBundle(current, true);
                  },
                },
          });
          if (idle) await selectAndPreviewBundle(added, true);
          return { ok: true, message };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Could not read bundle.';
          updateActivity(task, { state: 'error', detail: msg, progress: null });
          return { ok: false, message: msg };
        }
      });
    },
    [importLock, savedLoaded, selectAndPreviewBundle]
  );

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      void processImportedFiles(files);
      // Ready for the next pick while this one is still being added.
      e.target.value = '';
    },
    [processImportedFiles]
  );

  /** Saves the scroll speed choices and applies the result to the selected song. */
  const commitScrollPrefs = useCallback((next: ScrollPrefs) => {
    scrollPrefsRef.current = next;
    setScrollPrefsState(next);
    saveScrollPrefs(next);
    stateRef.current = applyScrollSpeed(stateRef.current, scrollSpeedFor(next, stateRef.current.song));
    setScrollSpeedState(stateRef.current.scrollSpeed);
    wakeRenderRef.current();
  }, []);

  const handleDeleteTrack = useCallback(
    async (e: React.MouseEvent, targetId: string) => {
      e.stopPropagation();
      setBundleError(null);
      selectionTickRef.current += 1;

      const remainingImported = importedRef.current.filter((b) => b.song.id !== targetId);
      importedRef.current = remainingImported;
      setImportedBundles(remainingImported);

      try {
        await deleteStoredTrack(targetId);
      } catch {
        // Non-fatal if browser storage refused deletion
      }
      StemAudioEngine.evictTrack(targetId);
      deleteBestMisses(targetId);
      deleteRecord(targetId);
      commitTierPrefs(forgetSongTier(tierPrefsRef.current, targetId));
      commitScrollPrefs(forgetSongSpeed(scrollPrefsRef.current, targetId));
      setRecords(loadRecords());
      setBestMissesMap((prev) => {
        if (!Object.prototype.hasOwnProperty.call(prev, targetId)) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });

      if (bundleRef.current.song.id === targetId) {
        const fallback = remainingImported[0] ?? DEMO_SONGS[0];
        await selectAndPreviewBundle(fallback, true);
      }
    },
    [commitScrollPrefs, commitTierPrefs, selectAndPreviewBundle]
  );

  const handleSwitchStem = useCallback(
    (stem: StemId) => {
      const { state: next, events } = applySwitchStem(stateRef.current, stem);
      if (next === stateRef.current && events.length === 0) return;
      stateRef.current = next;
      applyFeedbackEffects(events, true);
      syncStemUi();
      wakeRenderRef.current();
    },
    [applyFeedbackEffects, syncStemUi]
  );

  const handleToggleMute = useCallback(() => {
    const nextMuted = !stateRef.current.muted;
    stateRef.current = { ...stateRef.current, muted: nextMuted };
    setMuted(nextMuted);
    audioRef.current?.setMuted(nextMuted);
  }, []);

  const handleChangeLaneCount = useCallback((count: LaneCount) => {
    activePointersRef.current.clear();
    stateRef.current = applyLaneCount(stateRef.current, count);
    setLaneCountState(count);
    saveUserPrefs({ laneCount: count });
    document.body.dataset.lanes = String(count);
    wakeRenderRef.current();
  }, []);

  const handleChangeScrollSpeed = useCallback(
    (speed: number) => {
      commitScrollPrefs(chooseSpeed(scrollPrefsRef.current, stateRef.current.song, speed));
    },
    [commitScrollPrefs]
  );

  const handleChangeInputOffset = useCallback((ms: number) => {
    inputOffsetRef.current = ms;
    setInputOffsetMs(ms);
    stateRef.current = {
      ...stateRef.current,
      inputOffsetSec: (ms / 1000) * (drillRef.current?.view.rate ?? 1),
    };
    saveUserPrefs({ inputOffsetMs: ms });
  }, []);

  const handleToggleLatencySync = useCallback(() => {
    const next = !latencySyncRef.current;
    latencySyncRef.current = next;
    setLatencySync(next);
    saveUserPrefs({ latencySync: next });
  }, []);

  const handleToggleVenueMotion = useCallback(() => {
    const next = !venueMotionRef.current;
    venueMotionRef.current = next;
    setVenueMotion(next);
    rendererRef.current?.setMotion(next);
    saveUserPrefs({ venueMotion: next });
    wakeRenderRef.current();
  }, []);

  const handleToggleSectionFlow = useCallback(() => {
    const next = !sectionFlowRef.current;
    sectionFlowRef.current = next;
    setSectionFlow(next);
    saveUserPrefs({ sectionFlow: next });
    rendererRef.current?.refreshFlow();
    wakeRenderRef.current();
  }, []);

  /** The player picked a tier. On the menu the preview highway shows it at once. */
  const handleChooseTier = useCallback(
    (bundle: PlayableSongBundle, tier: Tier) => {
      commitTierPrefs(chooseTier(tierPrefsRef.current, bundle.song.id, tier));
      const s = stateRef.current;
      if (s.phase !== 'title' || bundleRef.current.song.id !== bundle.song.id) return;
      // Only the chart changes: the audio preview carries on.
      const next = createInitialState(arranged(bundle), s.laneCount, s.scrollSpeed);
      stateRef.current = { ...next, muted: s.muted };
      syncStemUi();
      wakeRenderRef.current();
    },
    [arranged, commitTierPrefs, syncStemUi]
  );

  // Re-chart tracks saved before the audio-driven engines, one at a time in the background.
  const importedRef = useRef<RealStemSongBundle[]>([]);
  importedRef.current = importedBundles;
  const upgradeSavedCharts = useCallback(async (stored: RealStemSongBundle[], cancelled: () => boolean) => {
    for (const bundle of stored) {
      if (cancelled()) return;
      const stale = bundle.song.charterVersion !== CHARTER_VERSION;
      // Charted already, but from before lead-in noise and silent tails were measured.
      const unmeasured = bundle.song.bounds?.v !== BOUNDS_VERSION;
      if (!stale && !unmeasured) continue;
      // Decoding and charting would cause frame drops mid-song, so wait for a break.
      while (stateRef.current.phase === 'playing' && !cancelled()) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (cancelled()) return;
      const song = stale
        ? await applyAudioCharts(
            bundle.song,
            bundle.audioBuffers,
            bundle.analysis ? normalizeDrumClasses(bundle.analysis).events : {},
            stateRef.current.laneCount,
            bundle.backingAudio
          )
        : await measureSongBounds(bundle.song, bundle.audioBuffers, bundle.backingAudio);
      if (cancelled()) return;
      if (song === bundle.song) continue;
      const next = importedRef.current.map((b) => (b.song.id === song.id ? { ...b, song } : b));
      importedRef.current = next;
      setImportedBundles(next);
      if (stale) {
        // Old best scores belong to the old chart.
        deleteBestMisses(song.id);
        deleteRecord(song.id);
      } else {
        // Only noise was removed: it is the same song, so the bests stay.
        migrateRecordChart(song.id, chartSignature(bundle.song), chartSignature(song));
      }
      setRecords(loadRecords());
      setBestMissesMap(loadBestMissesMap());
      await updateStoredSong(song);
    }
  }, []);

  const [rechartingId, setRechartingId] = useState<string | null>(null);
  /** Player asked for this saved song to be charted with the latest engines. */
  const handleRechart = useCallback(
    async (songId: string) => {
      const bundle = importedRef.current.find((b) => b.song.id === songId);
      if (!bundle?.analysis) return;
      setRechartingId(songId);
      try {
        const analysis = normalizeDrumClasses(bundle.analysis);
        const song = await applyAudioCharts(
          {
            ...bundle.song,
            bpm: analysis.bpm,
            downbeats: analysis.downbeats,
            sections: analysis.sections ?? bundle.song.sections,
            chartRevision: undefined,
          },
          bundle.audioBuffers,
          analysis.events,
          bundle.song.nativeLaneCount ?? stateRef.current.laneCount,
          bundle.backingAudio
        );
        // Charting failed: the old chart and its bests stay.
        if (song.chartRevision !== CHART_REVISION) return;
        while (stateRef.current.phase === 'playing') {
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        // Deleted in the meantime.
        if (!importedRef.current.some((b) => b.song.id === songId)) return;
        const updated = { ...bundle, song };
        const next = importedRef.current.map((b) => (b.song.id === songId ? updated : b));
        importedRef.current = next;
        setImportedBundles(next);
        deleteBestMisses(songId);
        deleteRecord(songId);
        setRecords(loadRecords());
        setBestMissesMap(loadBestMissesMap());
        await updateStoredSong(song);
        if (stateRef.current.phase === 'title' && bundleRef.current.song.id === songId) {
          void selectAndPreviewBundle(updated, false);
        }
      } finally {
        setRechartingId(null);
      }
    },
    [selectAndPreviewBundle]
  );

  // Today's goals, picked once the saved songs are known. Re-checked on each visit
  // to the menu, so a tab left open overnight gets the new day's list.
  useEffect(() => {
    if (!libraryReady || phase !== 'title') return;
    const current = loadCareer();
    const next = withSetlist(current, localDay(), setlistSongs(allBundles), ratingOf(records));
    if (next !== current) saveCareer(next);
    setCareer(next);
  }, [allBundles, libraryReady, phase, records]);

  const openCareer = () => {
    // A menu left open past midnight gets the new day's goals on the way in.
    if (libraryReady) {
      const next = withSetlist(loadCareer(), localDay(), setlistSongs(allBundles), ratingOf(records));
      saveCareer(next);
      setCareer(next);
    }
    setPlayerOpen(true);
  };

  // Load persisted user tracks from IndexedDB on mount
  // New feats or mastery grow the highway as soon as the record is saved.
  useEffect(() => {
    rendererRef.current?.refreshRoadSong();
    wakeRenderRef.current();
  }, [records]);

  useEffect(() => {
    let cancelled = false;
    void loadStoredTracks()
      .then((saved) => {
        if (cancelled) return;
        // Charts saved by earlier versions get the two-thumb rule as they load.
        const stored = saved.map((b) => ({ ...b, song: makeTwoThumbPlayable(b.song) }));
        // Keeps a track added before a very slow load came back.
        const early = importedRef.current.filter((b) => !stored.some((s) => s.song.id === b.song.id));
        importedRef.current = [...early, ...stored];
        setImportedBundles(importedRef.current);
        setLibraryReady(true);
        savedLoaded.resolve();
        upgradeSavedCharts(stored, () => cancelled).catch(() => {});

        const lastId = initialPrefs.lastSongId;
        // Skip if the player already picked something while the library was loading.
        if (lastId && stateRef.current.phase === 'title' && bundleRef.current === initialBundle) {
          const matched = stored.find((b) => b.song.id === lastId);
          if (matched) {
            void selectAndPreviewBundle(matched, false);
          }
        }
      })
      .catch(() => {
        if (cancelled) return;
        setLibraryReady(true);
        savedLoaded.resolve();
      });

    return () => {
      cancelled = true;
    };
  }, [initialBundle, initialPrefs.lastSongId, savedLoaded, selectAndPreviewBundle, upgradeSavedCharts]);

  // Background work keeps out of the way while a run is moving.
  useEffect(() => setGameplayActive(phase === 'playing'), [phase]);


  // Mount Canvas renderer, Web Audio engine, and 60fps loop once
  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const renderer = new HighwayRenderer(host);
    const audio = new StemAudioEngine();
    audio.load(bundleRef.current);

    rendererRef.current = renderer;
    renderer.setRoadSongSource((song) =>
      buildRoadSong(song, recordFor(loadRecords(), song), sceneTakeRef.current)
    );
    audioRef.current = audio;
    renderer.setMotion(venueMotionRef.current);
    renderer.setFlowSource(flowOf);

    document.body.dataset.lanes = String(stateRef.current.laneCount);
    syncBodyState(stateRef.current.phase);

    // ?autostart=1 support for direct entry / automated verification
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
      const initS = stateRef.current;
      const geom = renderer.getGeometry();
      const useCountdown = shouldStartWithCountdown(
        initS.song,
        initS.activeStem,
        speedAt(initS, 0),
        geom.perspectiveRatio,
        geom.lookaheadScale
      );
      stateRef.current = {
        ...initS,
        phase: 'playing',
        songTime: useCountdown ? 0 - getStartLeadInSec(initS.song) : 0,
      };
      countdownRef.current = useCountdown ? COUNTDOWN_SECONDS : 0;
      startRun();
      setPhase('playing');
      audio.setFocusMix(true, initS.activeStem);
      if (useCountdown) {
        setCountdownDisplay(COUNTDOWN_SECONDS);
      } else {
        setCountdownDisplay(null);
        audio.start(0);
      }
      syncBodyState('playing');
    } else {
      // Queue default song background preview on the Song Menu at full balanced mix
      audio.setFocusMix(false, stateRef.current.activeStem);
      audio.start(0);
    }

    let lastTime = performance.now();
    let rafId = 0;
    let loopActive = true;
    let disposed = false;
    let lastClockText = '';
    let lastCountdownShown: number | null = countdownRef.current > 0 ? COUNTDOWN_SECONDS : null;

    const scheduleNext = () => {
      if (disposed || !loopActive) return;
      rafId = requestAnimationFrame(frame);
    };

    const wakeLoop = () => {
      if (disposed) return;
      if (stateRef.current.phase === 'paused' && !document.hidden) {
        renderer.render(stateRef.current, 1 / 60);
      }
      if (!loopActive && !document.hidden) {
        loopActive = true;
        lastTime = performance.now();
        scheduleNext();
      }
    };
    wakeRenderRef.current = wakeLoop;

    const frame = (now: number) => {
      if (disposed) return;
      const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const s = stateRef.current;
      if (s.phase === 'title') {
        audio.tick();
      } else if (s.phase === 'playing') {
        clockHeldRef.current = false;
        if (countdownRef.current > 0) {
          // Hold highway & audio frozen at s.songTime while 3 -> 2 -> 1 counts down
          countdownRef.current = Math.max(0, countdownRef.current - dt);
          if (countdownRef.current <= 0) {
            countdownRef.current = 0;
            // Before 0:00 the lead-in branch below starts the audio.
            if (s.songTime >= 0) audio.start(s.songTime);
            if (lastCountdownShown !== null) {
              lastCountdownShown = null;
              setCountdownDisplay(null);
            }
          } else {
            const nextCount = Math.min(COUNTDOWN_SECONDS, Math.max(1, Math.ceil(countdownRef.current)));
            if (nextCount !== lastCountdownShown) {
              lastCountdownShown = nextCount;
              setCountdownDisplay(nextCount);
            }
          }
        } else if (s.songTime < 0) {
          // Short silent run-up after a start countdown (see getStartLeadInSec).
          const nextTime = Math.min(0, s.songTime + dt * (drillRef.current?.view.rate ?? 1));
          if (nextTime >= 0) audio.start(0);
          const { state: advanced, events } = advancePlayback(s, nextTime);
          stateRef.current = advanced;
          if (events.length > 0) {
            applyFeedbackEffects(events);
          }
        } else {
          if (lastCountdownShown !== null) {
            lastCountdownShown = null;
            setCountdownDisplay(null);
          }
          const tick = audio.tick();
          const lag = outputLagSec();
          const heard = heardSongTime(s.songTime, tick.songTime, lag);
          clockHeldRef.current = lag > 0 && tick.songTime - lag < s.songTime - 0.001;
          // Say why the highway is about to speed up, so it never feels random.
          const cue = flowOf(s.song)?.cues.find((c) => c.time > s.songTime && c.time <= heard);
          if (cue) hudRef.current?.callout(`${cue.label} · faster`, STEM_THEMES[s.activeStem].accent);
          // Usually the end of the file; earlier when only silence is left.
          const finishAt = finishTime(s.song);
          const drill = drillRef.current;
          if (drill && (tick.wrapped || heard >= Math.min(drill.section.end + 0.3, finishAt))) {
            // A drill loops instead of ending, and is never scored or recorded.
            finishPassRef.current();
          } else if (tick.wrapped || heard >= finishAt) {
            if (tick.wrapped || finishAt >= s.song.duration) audio.pause();
            else audio.fadeOut(END_FADE_SEC);
            countdownRef.current = 0;
            activePointersRef.current.clear();
            const ended = { ...finalizeSongEnd(s), songTime: finishAt };
            stateRef.current = ended;
            setCountdownDisplay(null);
            const scorer = scorerRef.current;
            if (scorer) {
              // Sustains still held when the song ends count as carried.
              applyFeedbackEffects(
                s.stems[s.activeStem].activeHolds
                  .filter((hold) => !hold.lifted)
                  .map((hold) => ({
                    type: 'hold_complete' as const,
                    stem: s.activeStem,
                    lanes: [],
                    songTime: finishAt,
                    chord: false,
                    holdSec: hold.lengthSec,
                    sustains: [{ noteId: hold.noteId, heldSec: hold.lengthSec }],
                  }))
              );
              scorer.finish(finishAt);
              const report = buildReport(scorer);
              // A run with nothing played is not worth recording.
              const run = gradeRun(ended.song, report, finishAt);
              const ratingBefore = ratingOf(loadRecords());
              const saved = report.totalHits > 0 ? commitRun(ended.song, report, run) : null;
              const after = loadRecords();
              const rating = ratingOf(after);
              const today = localDay();
              const gain = applyRun(
                withSetlist(loadCareer(), today, setlistSongs(allBundlesRef.current), ratingBefore),
                today,
                report,
                run.grade,
                ended.song.id
              );
              if (gain.xp > 0) {
                saveCareer(gain.career);
                setCareer(gain.career);
              }
              const played: Tier = ended.song.tier ?? 1;
              const { available } = bundleArrangements(bundleRef.current);
              let opened: Tier | null = null;
              if (saved) {
                const key = recordKey(ended.song);
                const bestResult = saveBestMisses(key, report.totalMissed);
                setSummaryBest(bestResult);
                if (bestResult.isNewBest) {
                  setBestMissesMap((prev) => ({ ...prev, [key]: bestResult.best }));
                }
                setRecords(loadRecords());
                const unlock = applyUnlock(tierPrefsRef.current, ended.song.id, played, available, {
                  accuracy: report.accuracy,
                  participation: run.participation,
                  hits: report.totalHits,
                });
                opened = unlock.opened;
                if (opened) commitTierPrefs(unlock.prefs);
              }
              const upNext = (played + 1) as Tier;
              setRunResult({
                report,
                previous: saved ? saved.previous : recordFor(loadRecords(), ended.song),
                record: saved ? saved.record : recordFor(loadRecords(), ended.song),
                duration: finishAt,
                meta: {
                  run,
                  rating,
                  ratingGain: rating - ratingBefore,
                  target: nextTarget(report, run, typicalTargets(ended.song)),
                  gain,
                  weak: weakSpot(ended.song, report.targets),
                  tier: {
                    played,
                    opened,
                    locked:
                      played < 3 &&
                      available.includes(upNext) &&
                      unlockedTier(tierPrefsRef.current, ended.song.id) < upNext
                        ? upNext
                        : null,
                  },
                },
              });
              setFinale(true);
              renderer.flare();
            }
            setPhase('ended');
            syncStemUi();
            syncBodyState('ended');
            if (timeDisplayRef.current) {
              lastClockText = formatClock(finishAt);
              timeDisplayRef.current.textContent = lastClockText;
            }
          } else {
            const { state: advanced, events } = advancePlayback(s, heard);
            stateRef.current = advanced;
            if (events.length > 0) {
              applyFeedbackEffects(events);
            }
          }
        }

        if (stateRef.current.phase === 'playing') {
          // Sustain points tick up for as long as the note is held.
          const live = stateRef.current;
          if (countdownRef.current <= 0 && live.songTime > 0) {
            scorerRef.current?.sustain(
              live.activeStem,
              live.stems[live.activeStem].activeHolds,
              live.songTime - (live.inputOffsetSec ?? 0)
            );
          }
          scorerRef.current?.advance(Math.max(0, stateRef.current.songTime));
          refreshRunUi();
        }

        if (timeDisplayRef.current) {
          const formatted = formatClock(Math.max(0, stateRef.current.songTime));
          if (formatted !== lastClockText) {
            lastClockText = formatted;
            timeDisplayRef.current.textContent = formatted;
          }
        }
      }

      const renderState = stateRef.current;
      const clockRate =
        renderState.phase === 'playing' && countdownRef.current <= 0 && !clockHeldRef.current
          ? (drillRef.current?.view.rate ?? 1)
          : 0;
      renderer.render(renderState, dt, clockRate);

      if (renderer.isIdle(stateRef.current)) {
        loopActive = false;
        rafId = 0;
        return;
      }

      scheduleNext();
    };

    const releaseAll = () => {
      activePointersRef.current.clear();
      if (stateRef.current.pressedLanes.some(Boolean)) {
        stateRef.current = clearAllPressedLanes(stateRef.current);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        releaseAll();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = 0;
        }
        loopActive = false;
        if (stateRef.current.phase === 'playing') {
          countdownRef.current = 0;
          setCountdownDisplay(null);
          audioRef.current?.pause();
          stateRef.current = clearAllPressedLanes({ ...stateRef.current, phase: 'paused' });
          setPhase('paused');
          syncBodyState('paused');
        } else if (stateRef.current.phase === 'title') {
          audioRef.current?.pause();
        }
      } else {
        if (stateRef.current.phase === 'title' && !previewPausedRef.current) {
          audioRef.current?.start();
        }
        wakeLoop();
      }
    };

    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', onVisibility);
    scheduleNext();

    return () => {
      disposed = true;
      loopActive = false;
      wakeRenderRef.current = () => {};
      cancelPreviewDecode();
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.dispose();
      audio.dispose();
      rendererRef.current = null;
      audioRef.current = null;
    };
  }, [applyFeedbackEffects, cancelPreviewDecode, refreshRunUi, startRun, syncBodyState]);

  // The highway has one place in the menu and another in play. Move between them
  // before the browser paints, so the new layout is never seen jumping in.
  const inMenu = phase === 'title';
  useLayoutEffect(() => {
    rendererRef.current?.relayout(
      venueMotionRef.current && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  }, [inMenu]);

  // The menu outlives the title phase by one exit animation.
  const [menuLingering, setMenuLingering] = useState<boolean>(true);
  useEffect(() => {
    if (inMenu) {
      setMenuLingering(true);
      return;
    }
    const timer = setTimeout(() => setMenuLingering(false), MENU_EXIT_MS);
    return () => clearTimeout(timer);
  }, [inMenu]);

  useKeyboardControls({
    stateRef,
    bundleRef,
    audioRef,
    drillRef,
    countdownRef,
    finaleRef,
    settingsOpenRef,
    showBackendFilesRef,
    playerOpenRef,
    statsOpenRef,
    setShowBackendFiles,
    setPlayerOpen,
    setStatsSongId,
    setFinale,
    applyFeedbackEffects,
    closeSettings,
    goToMenu,
    handleSwitchStem,
    handleToggleMute,
    liveSongTime,
    playBundle,
    restartGame,
    togglePauseResume,
  });

  // Multi-touch / pointer whole-column lane handlers
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (settingsOpenRef.current) return;
      const s = stateRef.current;
      const renderer = rendererRef.current;
      if (s.phase !== 'playing' || !renderer) return;

      audioRef.current?.unlockFromGesture();

      const lane = renderer.screenToLane(e.clientX, e.clientY, s.laneCount);
      if (lane === -1) return;

      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore NotFoundError on cancelled/synthetic pointers so hits are never dropped
      }
      activePointersRef.current.set(e.pointerId, lane);

      // Counting back in: note the finger (to pick a sustain up again), judge nothing.
      if (countdownRef.current > 0) {
        stateRef.current = setLanePressed(s, lane, true);
        return;
      }

      const { state: next, events } = handleLanePress(s, lane, liveSongTime(s, e.timeStamp));
      stateRef.current = next;
      applyFeedbackEffects(events, true);
    },
    [applyFeedbackEffects, liveSongTime]
  );

  const handlePointerUpOrCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const lane = activePointersRef.current.get(e.pointerId);
      if (lane === undefined) return;
      activePointersRef.current.delete(e.pointerId);

      for (const activeLane of activePointersRef.current.values()) {
        if (activeLane === lane) return;
      }

      const s = stateRef.current;
      const { state: next, events } = handleLaneRelease(s, lane, liveSongTime(s, e.timeStamp));
      stateRef.current = next;
      applyFeedbackEffects(events, true);
    },
    [applyFeedbackEffects, liveSongTime]
  );

  const rating = ratingOf(records);
  const currentSong = bundleRef.current.song;
  const songDefaultSpeed = defaultScrollSpeed(currentSong.bpm);
  const statsBundle = statsSongId ? allBundles.find((b) => b.song.id === statsSongId) : undefined;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0B0D10]">
      <input
        ref={fileInputRef}
        type="file"
        accept=".zip,.json,.mp3,.flac,.ogg,.m4a,.wav,application/zip,application/json,audio/*"
        multiple
        onChange={handleFileChange}
        className="hidden"
        aria-label="Import Stemline bundle"
      />

      {/* Isolated Canvas2D highway host — full-bleed whole-column touch surface */}
      {/* On upright phones the menu preview sits above the song sheet (it tucks 1rem under its corners). */}
      <div
        ref={mountRef}
        className={`highway-surface absolute inset-0 ${
          inMenu
            ? 'side:left-[calc(var(--menu-side)-1rem)] sheet:bottom-[calc(var(--menu-sheet)-1rem)]'
            : ''
        }`}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
      />

      {/* PAGE 1: SONG MENU (my songs + shared library, with background preview) */}
      {(inMenu || menuLingering) && (
        <SongMenu
          leaving={!inMenu}
          tab={menuTab}
          onTabChange={setMenuTab}
          importedBundles={importedBundles}
          libraryReady={libraryReady}
          currentBundle={bundleRef.current}
          decodingId={decodingId}
          decodingTitle={decodingTitle}
          previewPaused={previewPaused}
          muted={muted}
          bundleLoading={bundleLoading}
          bundleError={bundleError}
          records={records}
          bestMissesMap={bestMissesMap}
          onUnlockAudio={() => audioRef.current?.unlockFromGesture()}
          onToggleMute={handleToggleMute}
          onOpenSettings={openSettings}
          onImportClick={handleTriggerImport}
          onImportFiles={processImportedFiles}
          onPreview={handlePreviewIconClick}
          onSelect={handleRowSelectClick}
          onStats={setStatsSongId}
          onPlay={(bundle) => void playBundle(bundle)}
          onDrill={(bundle, spot) => void playBundle(bundle, spot)}
          onDelete={(e, id) => void handleDeleteTrack(e, id)}
          playerChip={<PlayerChip rating={rating} career={career} onOpen={openCareer} />}
          tierPrefs={tierPrefs}
          arranged={arranged}
          onChooseTier={handleChooseTier}
        />
      )}

      {/* PAGE 2: GAMEPLAY LOOP HUD */}
      {phase !== 'title' && (
        <GameHud
          title={currentSong.title}
          tier={stateRef.current.song.tier}
          scrollSpeed={scrollSpeed}
          phase={phase}
          muted={muted}
          drillView={drillView}
          availableStems={availableStems}
          activeStem={activeStem}
          duckedMap={duckedMap}
          timeDisplayRef={timeDisplayRef}
          meterRefs={meterRefs}
          hudRef={hudRef}
          scorerRef={scorerRef}
          bestPaceRef={bestPaceRef}
          stateRef={stateRef}
          onExit={goToMenu}
          onRestart={restartGame}
          onTogglePause={togglePauseResume}
          onToggleMute={handleToggleMute}
          onOpenSettings={openSettings}
          onSwitchStem={handleSwitchStem}
          onDrillSpeed={changeDrillSpeed}
        />
      )}

      {phase === 'playing' && countdownDisplay !== null && (
        <CountdownOverlay count={countdownDisplay} drillStem={drillView?.stem} />
      )}

      {phase === 'paused' && !settingsOpen && !drillView?.done && (
        <PausedOverlay onResume={resumeGame} />
      )}

      {/* END-OF-SONG RESULTS */}
      {phase === 'ended' && runResult && !settingsOpen && finale && (
        <Finale
          title={currentSong.title}
          fullCombo={runResult.report.totalMissed === 0 && runResult.report.totalHits >= 20}
          accent={STEM_THEMES[activeStem].accent}
          onDone={() => setFinale(false)}
        />
      )}
      {phase === 'ended' && runResult && !settingsOpen && !finale && (
        <ResultsScreen
          title={currentSong.title}
          result={runResult}
          bestMissed={summaryBest}
          inputOffsetMs={inputOffsetMs}
          onApplyOffset={handleChangeInputOffset}
          onMenu={goToMenu}
          onReplay={restartGame}
          onDrill={(spot) => void playBundle(bundleRef.current, spot)}
          onPlayTier={(tier) => {
            handleChooseTier(bundleRef.current, tier);
            void playBundle(bundleRef.current);
          }}
        />
      )}

      {drillView?.done && !settingsOpen && (
        <DrillCleared
          label={drillView.label}
          onPlaySong={() => void playBundle(drillRef.current?.full ?? bundleRef.current)}
          onAgain={restartDrill}
          onExit={goToMenu}
        />
      )}

      {phase === 'title' && playerOpen && (
        <PlayerSheet
          rating={rating}
          career={career}
          onPlaySong={(id) => {
            const bundle = allBundles.find((b) => b.song.id === id);
            if (!bundle || bundleLoading) return;
            setPlayerOpen(false);
            void playBundle(bundle);
          }}
          onClose={() => setPlayerOpen(false)}
        />
      )}

      {/* SONG CARD — bests and achievements, readable without playing */}
      {phase === 'title' && statsBundle && (
        <SongStatsModal
          song={arranged(statsBundle)}
          record={recordFor(records, arranged(statsBundle))}
          fewestMisses={bestMissesMap[recordKey(arranged(statsBundle))]}
          tierPicker={
            <TierPicker
              key={statsBundle.song.id}
              className="mt-2 short:mt-1"
              available={bundleArrangements(statsBundle).available}
              unlocked={unlockedTier(tierPrefs, statsBundle.song.id)}
              selected={arranged(statsBundle).tier ?? 1}
              onChoose={(tier) => handleChooseTier(statsBundle, tier)}
            />
          }
          scrollSpeed={scrollSpeedFor(scrollPrefs, statsBundle.song)}
          playDisabled={bundleLoading}
          onPlay={() => {
            setStatsSongId(null);
            void playBundle(statsBundle);
          }}
          onClose={() => setStatsSongId(null)}
          rechart={
            'analysis' in statsBundle &&
            statsBundle.analysis &&
            statsBundle.song.charterVersion === CHARTER_VERSION &&
            (statsBundle.song.chartRevision ?? 0) < CHART_REVISION
              ? {
                  busy: rechartingId === statsBundle.song.id,
                  run: () => void handleRechart(statsBundle.song.id),
                }
              : undefined
          }
          onDrill={(spot) => {
            setStatsSongId(null);
            void playBundle(statsBundle, spot);
          }}
        />
      )}

      {/* SETTINGS MODAL */}
      {settingsOpen && (
        <SettingsModal
          phase={phase}
          song={currentSong}
          songDefaultSpeed={songDefaultSpeed}
          scrollSpeed={scrollSpeed}
          scrollPrefs={scrollPrefs}
          scrollPrefsRef={scrollPrefsRef}
          laneCount={laneCount}
          inputOffsetMs={inputOffsetMs}
          latencySync={latencySync}
          latencyMs={latencySync ? audioRef.current?.getOutputLatencyMs() : undefined}
          venueMotion={venueMotion}
          sectionFlow={sectionFlow}
          commitScrollPrefs={commitScrollPrefs}
          onScrollSpeed={handleChangeScrollSpeed}
          onLaneCount={handleChangeLaneCount}
          onInputOffset={handleChangeInputOffset}
          onToggleLatencySync={handleToggleLatencySync}
          onToggleVenueMotion={handleToggleVenueMotion}
          onToggleSectionFlow={handleToggleSectionFlow}
          onOpenScripts={() => {
            setSettingsOpen(false);
            setShowBackendFiles(true);
          }}
          onSongMenu={goToMenu}
          onClose={closeSettings}
        />
      )}

      {showBackendFiles && (
        <BackendFilesModal onClose={() => setShowBackendFiles(false)} />
      )}
    </div>
  );
}
