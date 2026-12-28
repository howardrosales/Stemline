import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FolderUp,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Settings,
  Trash2,
  Trophy,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { ImportProgress, importStemlineBatch } from '../audio/bundleImport';
import { PlayableSongBundle, RealStemSongBundle, StemAudioEngine } from '../audio/stemSynth';
import { CHARTER_VERSION, applyAudioCharts } from '../audio/audioCharting';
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
import { commitRun, deleteRecord, loadRecords, recordFor, RecordsMap } from '../audio/runRecords';
import { STEM_THEMES } from '../game/rendering/atmosphere';
import { VENUE_STAGE_NAMES, toVenueStage } from '../game/rendering/venueStages';
import { buildReport } from '../game/scoring/report';
import { RunScorer, ScoreCallout, streakStep } from '../game/scoring/scorer';
import { BackendFilesModal } from './BackendFilesModal';
import { ResultsScreen, RunResult } from './ResultsScreen';
import { RunHud, RunHudHandle, paintStemMeter } from './RunHud';
import { SongRecordLine } from './SongRecordLine';
import { SongStatsModal } from './SongStatsModal';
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

function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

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
  const stateRef = useRef<EngineState>(
    createInitialState(
      initialBundle.song,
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
  const venueStageRef = useRef(toVenueStage(0));

  // Discrete React UI snapshot (never updated inside 60Hz loop)
  const [phase, setPhase] = useState<GamePhase>('title');
  const [importedBundles, setImportedBundles] = useState<RealStemSongBundle[]>([]);
  const [libraryReady, setLibraryReady] = useState<boolean>(false);
  const [bundleLoading, setBundleLoading] = useState<boolean>(false);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [decodingId, setDecodingId] = useState<string | null>(null);
  const [decodingTitle, setDecodingTitle] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState<boolean>(false);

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
  const venueMotionRef = useRef<boolean>(venueMotion);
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

  /** Redraws score, stem meters, venue intensity and streak stage from the current run. */
  const refreshRunUi = useCallback((quiet = false) => {
    const scorer = scorerRef.current;
    const time = Math.max(0, stateRef.current.songTime);
    if (scorer) {
      hudRef.current?.update(scorer, time, bestPaceRef.current);
      rendererRef.current?.setEnergy(scorer.layers(time) * 0.2 + Math.min(1, scorer.streak / 50) * 0.4);
    } else {
      rendererRef.current?.setEnergy(0);
    }
    const stage = toVenueStage(scorer ? streakStep(scorer.streak) - 1 : 0);
    if (stage !== venueStageRef.current) {
      const climbed = stage > venueStageRef.current;
      venueStageRef.current = stage;
      rendererRef.current?.setStage(stage);
      if (climbed) {
        rendererRef.current?.flare();
        // A lock callout from the same hit is more useful than the stage name.
        const stem = stateRef.current.activeStem;
        // Near-white: the venue's own accent disappears against its brighter skies.
        if (!quiet) hudRef.current?.callout(VENUE_STAGE_NAMES[stem][stage], '#FFF6E5');
      }
    }
    for (const stem of SPATIAL_STEM_ORDER) {
      paintStemMeter(meterRefs.current[stem], scorer, stem, time);
    }
  }, []);

  /** Fresh scorer for a run that starts from the top. */
  const startRun = useCallback(() => {
    stateRef.current = { ...stateRef.current, inputOffsetSec: inputOffsetRef.current / 1000 };
    const { song, activeStem: stem } = stateRef.current;
    scorerRef.current = new RunScorer(song, stem);
    bestPaceRef.current = recordFor(loadRecords(), song)?.pace ?? null;
    refreshRunUi();
  }, [refreshRunUi]);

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
  const liveSongTime = useCallback((s: EngineState) => {
    const now = audioRef.current?.getSongTime();
    if (s.songTime < 0 || countdownRef.current > 0 || now === undefined) return s.songTime;
    return now > s.songTime && now - s.songTime < 0.1 ? now : s.songTime;
  }, []);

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
          const rate = s.phase === 'playing' && countdownRef.current <= 0 ? 1 : 0;
          renderer.flushSnapshot(s, rate);
        }
      }

      const callouts = scorerRef.current?.apply(events) ?? [];
      for (const callout of callouts) celebrate(callout);
      if (events.length > 0) refreshRunUi(callouts.length > 0);

      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type === 'miss' && !ev.stale) renderer?.showTimingFeedback(ev.timingDelta ?? 0, true);
        if (ev.type === 'switch' && (s.phase === 'playing' || s.phase === 'paused')) {
          const stage = venueStageRef.current;
          hudRef.current?.callout(VENUE_STAGE_NAMES[ev.stem][stage], stage > 0 ? '#FFF6E5' : STEM_THEMES[ev.stem].accent);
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
        s.scrollSpeed,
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

  const restartGame = useCallback(() => {
    countdownRef.current = 0;
    audioRef.current?.restart();
    const base = resetSongRuntime(stateRef.current);
    const geom = rendererRef.current?.getGeometry();
    const useCountdown = shouldStartWithCountdown(
      base.song,
      base.activeStem,
      base.scrollSpeed,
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
  }, [startRun, syncBodyState, syncStemUi]);

  const selectAndPreviewBundle = useCallback(
    async (bundle: PlayableSongBundle, fromGesture = true) => {
      if (previewDebounceTimerRef.current) {
        clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = null;
      }

      const seq = ++decodeSeqRef.current;
      countdownRef.current = 0;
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
        bundle.song,
        stateRef.current.laneCount,
        scrollSpeedFor(scrollPrefsRef.current, bundle.song)
      );
      next.muted = stateRef.current.muted;
      next.phase = 'title';
      stateRef.current = next;
      setScrollSpeedState(next.scrollSpeed);
      scorerRef.current = null;
      refreshRunUi();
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
    [refreshRunUi, syncBodyState, syncStemUi]
  );

  const handlePreviewIconClick = useCallback(
    (e: React.MouseEvent, bundle: PlayableSongBundle) => {
      e.stopPropagation();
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
      if (bundleRef.current.song.id === bundle.song.id) {
        return;
      }
      void selectAndPreviewBundle(bundle, true);
    },
    [selectAndPreviewBundle]
  );

  const goToMenu = useCallback(() => {
    if (previewDebounceTimerRef.current) {
      clearTimeout(previewDebounceTimerRef.current);
      previewDebounceTimerRef.current = null;
    }
    decodeSeqRef.current += 1;
    countdownRef.current = 0;
    previewPausedRef.current = false;
    setPreviewPaused(false);
    activePointersRef.current.clear();
    const next = createInitialState(
      bundleRef.current.song,
      stateRef.current.laneCount,
      scrollSpeedFor(scrollPrefsRef.current, bundleRef.current.song)
    );
    next.muted = stateRef.current.muted;
    stateRef.current = next;
    setScrollSpeedState(next.scrollSpeed);
    scorerRef.current = null;
    refreshRunUi();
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
  }, [refreshRunUi, syncBodyState, syncStemUi]);

  /**
   * Launches the playable chart for `bundle`. Reuses already-decoded menu preview
   * buffers when available so hitting Play is instantaneous.
   */
  const playBundle = useCallback(
    async (requested: PlayableSongBundle) => {
      // A saved track may have been re-charted since this button's bundle was captured.
      const bundle =
        allBundlesRef.current.find((b) => b.song.id === requested.song.id) ?? requested;
      if (previewDebounceTimerRef.current) {
        clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = null;
      }
      const seq = ++decodeSeqRef.current;
      countdownRef.current = 0;
      bundleRef.current = bundle;
      setSongId(bundle.song.id);
      saveUserPrefs({ lastSongId: bundle.song.id });
      setBundleError(null);
      setImportNotice(null);
      setSettingsOpen(false);
      resumeAfterSettingsRef.current = false;
      activePointersRef.current.clear();

      const audio = audioRef.current;
      const alreadyReady = audio?.isBundleReady(bundle) ?? false;

      const base = createInitialState(
        bundle.song,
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

      const geom = rendererRef.current?.getGeometry();
      const useCountdown = shouldStartWithCountdown(
        base.song,
        base.activeStem,
        base.scrollSpeed,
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
    [startRun, syncBodyState, syncStemUi]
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
    setImportNotice(null);
    fileInputRef.current?.click();
  }, []);

  const processImportedFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      setBundleLoading(true);
      setBundleError(null);
      setImportNotice(null);
      setImportProgress({
        phase: 'reading',
        current: 0,
        total: files.length,
        currentTitle: files[0].name,
      });

      try {
        const { bundles, failed, duplicates } = await importStemlineBatch(
          files,
          stateRef.current.laneCount,
          (prog) => setImportProgress(prog),
          { existingTitles: importedBundles.map((b) => b.song.title) }
        );
        setImportProgress(null);

        if (bundles.length === 0) {
          const parts: string[] = [];
          if (duplicates.length > 0) {
            parts.push(
              `Skipped ${duplicates.length} ${duplicates.length === 1 ? 'duplicate' : 'duplicates'}`
            );
          }
          if (failed.length > 0) {
            parts.push(`${failed.length} failed`);
          }
          setImportNotice(parts.join(' · ') || 'No new tracks to add');
          setBundleLoading(false);
          return;
        }

        try {
          await saveStoredTracks(bundles);
        } catch {
          setBundleError('Loaded tracks for this session, but browser storage is full.');
        }

        setImportedBundles((prev) => [...bundles, ...prev]);

        const parts = [`Saved ${bundles.length} ${bundles.length === 1 ? 'track' : 'tracks'}`];
        if (duplicates.length > 0) {
          parts.push(`${duplicates.length} ${duplicates.length === 1 ? 'duplicate' : 'duplicates'} skipped`);
        }
        if (failed.length > 0) parts.push(`${failed.length} skipped`);
        setImportNotice(parts.join(' · '));
        setBundleLoading(false);

        // Select the newly uploaded track and preview it in the menu background
        await selectAndPreviewBundle(bundles[0], true);
      } catch (err) {
        setImportProgress(null);
        const msg = err instanceof Error ? err.message : 'Could not read bundle.';
        setBundleError(msg);
      } finally {
        setImportProgress(null);
        setBundleLoading(false);
      }
    },
    [importedBundles, selectAndPreviewBundle]
  );

  const handleFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;
      await processImportedFiles(files);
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
      setImportNotice(null);

      const remainingImported = importedBundles.filter((b) => b.song.id !== targetId);
      setImportedBundles(remainingImported);

      try {
        await deleteStoredTrack(targetId);
      } catch {
        // Non-fatal if browser storage refused deletion
      }
      StemAudioEngine.evictTrack(targetId);
      deleteBestMisses(targetId);
      deleteRecord(targetId);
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
    [commitScrollPrefs, importedBundles, selectAndPreviewBundle]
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
    stateRef.current = { ...stateRef.current, inputOffsetSec: ms / 1000 };
    saveUserPrefs({ inputOffsetMs: ms });
  }, []);

  const handleToggleVenueMotion = useCallback(() => {
    const next = !venueMotionRef.current;
    venueMotionRef.current = next;
    setVenueMotion(next);
    rendererRef.current?.setMotion(next);
    saveUserPrefs({ venueMotion: next });
    wakeRenderRef.current();
  }, []);

  // Re-chart tracks saved before the audio-driven engines, one at a time in the background.
  const importedRef = useRef<RealStemSongBundle[]>([]);
  importedRef.current = importedBundles;
  const upgradeSavedCharts = useCallback(async (stored: RealStemSongBundle[], cancelled: () => boolean) => {
    for (const bundle of stored) {
      if (cancelled()) return;
      if (bundle.song.charterVersion === CHARTER_VERSION) continue;
      // Decoding and charting would cause frame drops mid-song, so wait for a break.
      while (stateRef.current.phase === 'playing' && !cancelled()) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (cancelled()) return;
      const song = await applyAudioCharts(bundle.song, bundle.audioBuffers, {}, stateRef.current.laneCount);
      if (cancelled()) return;
      if (song === bundle.song) continue;
      const next = importedRef.current.map((b) => (b.song.id === song.id ? { ...b, song } : b));
      importedRef.current = next;
      setImportedBundles(next);
      // Old best scores belong to the old chart.
      deleteBestMisses(song.id);
      deleteRecord(song.id);
      setRecords(loadRecords());
      setBestMissesMap(loadBestMissesMap());
      await updateStoredSong(song);
    }
  }, []);

  // Load persisted user tracks from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    void loadStoredTracks()
      .then((saved) => {
        if (cancelled) return;
        // Charts saved by earlier versions get the two-thumb rule as they load.
        const stored = saved.map((b) => ({ ...b, song: makeTwoThumbPlayable(b.song) }));
        setImportedBundles(stored);
        importedRef.current = stored;
        setLibraryReady(true);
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
        if (!cancelled) setLibraryReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [initialBundle, initialPrefs.lastSongId, selectAndPreviewBundle, upgradeSavedCharts]);

  // Mount Canvas renderer, Web Audio engine, and 60fps loop once
  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const renderer = new HighwayRenderer(host);
    const audio = new StemAudioEngine();
    audio.load(bundleRef.current);

    rendererRef.current = renderer;
    audioRef.current = audio;
    renderer.setMotion(venueMotionRef.current);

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
        initS.scrollSpeed,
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
          const nextTime = Math.min(0, s.songTime + dt);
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
          if (tick.wrapped) {
            audio.pause();
            countdownRef.current = 0;
            activePointersRef.current.clear();
            const ended = finalizeSongEnd(s);
            stateRef.current = ended;
            setCountdownDisplay(null);
            const scorer = scorerRef.current;
            if (scorer) {
              // Sustains still held when the song ends count as carried.
              applyFeedbackEffects(
                s.stems[s.activeStem].activeHolds.map((hold) => ({
                  type: 'hold_complete' as const,
                  stem: s.activeStem,
                  lanes: [],
                  songTime: ended.song.duration,
                  chord: false,
                  holdSec: hold.lengthSec,
                }))
              );
              scorer.finish(ended.song.duration);
              const report = buildReport(scorer);
              // A run with nothing played is not worth recording.
              const saved = report.totalHits > 0 ? commitRun(ended.song, report) : null;
              if (saved) {
                const bestResult = saveBestMisses(ended.song.id, report.totalMissed);
                setSummaryBest(bestResult);
                if (bestResult.isNewBest) {
                  setBestMissesMap((prev) => ({ ...prev, [ended.song.id]: bestResult.best }));
                }
                setRecords(loadRecords());
              }
              setRunResult({
                report,
                previous: saved ? saved.previous : recordFor(loadRecords(), ended.song),
                record: saved ? saved.record : recordFor(loadRecords(), ended.song),
                duration: ended.song.duration,
              });
            }
            setPhase('ended');
            syncStemUi();
            syncBodyState('ended');
            if (timeDisplayRef.current) {
              lastClockText = formatClock(ended.song.duration);
              timeDisplayRef.current.textContent = lastClockText;
            }
          } else {
            const { state: advanced, events } = advancePlayback(s, tick.songTime);
            stateRef.current = advanced;
            if (events.length > 0) {
              applyFeedbackEffects(events);
            }
          }
        }

        if (stateRef.current.phase === 'playing') {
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
        renderState.phase === 'playing' && countdownRef.current <= 0 ? 1 : 0;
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
      if (previewDebounceTimerRef.current) {
        clearTimeout(previewDebounceTimerRef.current);
        previewDebounceTimerRef.current = null;
      }
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('blur', releaseAll);
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.dispose();
      audio.dispose();
      rendererRef.current = null;
      audioRef.current = null;
    };
  }, [applyFeedbackEffects, refreshRunUi, startRun, syncBodyState]);

  // Keyboard bindings: osu!mania 4K (D F J K) & 5K (D F Space J K), 1-5 stem switch, Esc/P/Space(4K) pause toggle, M mute, R restart
  useEffect(() => {
    const keyMap4: Record<string, number> = {
      KeyD: 0,
      KeyF: 1,
      KeyJ: 2,
      KeyK: 3,
    };
    const keyMap5: Record<string, number> = {
      KeyD: 0,
      KeyF: 1,
      Space: 2,
      KeyJ: 3,
      KeyK: 4,
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;

      if (settingsOpenRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          closeSettings();
        }
        return;
      }

      if (showBackendFilesRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setShowBackendFiles(false);
        }
        return;
      }

      // The song card is a dialog: keys must not start or steer a song behind it.
      if (statsOpenRef.current) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setStatsSongId(null);
        }
        return;
      }

      const s = stateRef.current;

      // A keyboard-focused button keeps its own action (another row's Play, "Song menu"...).
      if ((s.phase === 'title' || s.phase === 'ended') && (e.code === 'Enter' || e.code === 'Space')) {
        const control = (e.target as HTMLElement | null)?.closest?.('button, input, summary, a');
        if (control && control.getAttribute('data-select-song') !== bundleRef.current.song.id) return;
      }

      if (s.phase === 'title') {
        if (e.code === 'Enter' || e.code === 'Space') {
          e.preventDefault();
          void playBundle(bundleRef.current);
        }
        return;
      }

      if (s.phase === 'ended') {
        if (e.code === 'Enter' || e.code === 'Space' || e.code === 'KeyR') {
          e.preventDefault();
          restartGame();
        } else if (e.code === 'Escape') {
          e.preventDefault();
          goToMenu();
        }
        return;
      }

      if (e.code === 'Escape' || e.code === 'KeyP') {
        e.preventDefault();
        togglePauseResume();
        return;
      }

      if (e.code === 'Space' && (s.phase === 'paused' || (s.phase === 'playing' && s.laneCount === 4))) {
        e.preventDefault();
        togglePauseResume();
        return;
      }

      if (e.code === 'KeyM') {
        handleToggleMute();
        return;
      }

      if (e.code === 'KeyR' && (s.phase === 'playing' || s.phase === 'paused')) {
        restartGame();
        return;
      }

      audioRef.current?.unlockFromGesture();

      if (e.code.startsWith('Digit')) {
        const idx = Number(e.code.replace('Digit', '')) - 1;
        if (idx >= 0 && idx < SPATIAL_STEM_ORDER.length) {
          handleSwitchStem(SPATIAL_STEM_ORDER[idx]);
          return;
        }
      }

      const laneMap = s.laneCount === 4 ? keyMap4 : keyMap5;
      const lane = laneMap[e.code];
      if (lane !== undefined && lane < s.laneCount && s.phase === 'playing' && countdownRef.current <= 0) {
        e.preventDefault();
        const { state: next, events } = handleLanePress(s, lane, liveSongTime(s));
        stateRef.current = next;
        applyFeedbackEffects(events, true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const s = stateRef.current;
      const laneMap = s.laneCount === 4 ? keyMap4 : keyMap5;
      const lane = laneMap[e.code];
      // Only release what was actually pressed: the Space that resumes a paused
      // 5-lane run must not drop the sustain waiting in the middle lane.
      if (lane !== undefined && lane < s.laneCount && s.pressedLanes[lane]) {
        const { state: next, events } = handleLaneRelease(s, lane, liveSongTime(s));
        stateRef.current = next;
        applyFeedbackEffects(events, true);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [
    applyFeedbackEffects,
    closeSettings,
    goToMenu,
    handleSwitchStem,
    handleToggleMute,
    liveSongTime,
    playBundle,
    restartGame,
    togglePauseResume,
  ]);

  // Multi-touch / pointer whole-column lane handlers
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (settingsOpenRef.current || countdownRef.current > 0) return;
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

      const { state: next, events } = handleLanePress(s, lane, liveSongTime(s));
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
      const { state: next, events } = handleLaneRelease(s, lane, liveSongTime(s));
      stateRef.current = next;
      applyFeedbackEffects(events, true);
    },
    [applyFeedbackEffects, liveSongTime]
  );

  const currentSong = bundleRef.current.song;
  const songDefaultSpeed = defaultScrollSpeed(currentSong.bpm);
  const statsBundle = statsSongId ? allBundles.find((b) => b.song.id === statsSongId) : undefined;
  const activeDucked = duckedMap[activeStem];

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
      <div
        ref={mountRef}
        className="highway-surface absolute inset-0"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
      />

      {/* PAGE 1: STREAMLINED SONG MENU (SELECT + BACKGROUND PREVIEW + PLAY) */}
      {phase === 'title' && (
        <div
          className="fixed inset-0 z-20 flex flex-col bg-[#0B0D10]/80"
          onPointerDown={() => {
            audioRef.current?.unlockFromGesture();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            if (!dragActive) setDragActive(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragActive(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            if (e.dataTransfer.files?.length) {
              void processImportedFiles(e.dataTransfer.files);
            }
          }}
        >
          {/* Compact Top Bar */}
          <header className="mx-auto flex w-full max-w-2xl shrink-0 items-center justify-between gap-4 px-4 pt-4 pb-2 sm:px-6 sm:pt-6">
            <svg
              width="148"
              height="36"
              viewBox="0 0 148 36"
              role="img"
              aria-label="Stemline"
              className="shrink-0"
            >
              <line x1="2" y1="31" x2="146" y2="31" stroke="#F4F2ED" strokeOpacity="0.2" strokeWidth="1.5" />
              <line x1="2" y1="31" x2="54" y2="31" stroke="#E5A93C" strokeWidth="2.5" strokeLinecap="round" />
              <text
                x="2"
                y="23"
                fill="#F4F2ED"
                fontFamily="Archivo, system-ui, sans-serif"
                fontWeight="700"
                fontSize="24"
                letterSpacing="-0.03em"
              >
                Stemline
              </text>
            </svg>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                aria-label={muted ? 'Unmute preview audio' : 'Mute preview audio'}
                onClick={handleToggleMute}
                className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#14181F]/90 text-[#F4F2ED]/85 ring-1 ring-[#F4F2ED]/10 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                {muted ? (
                  <VolumeX className="h-4 w-4 text-[#E05A47]" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                aria-label="Settings"
                onClick={openSettings}
                className="flex h-10 items-center gap-1.5 rounded-lg bg-[#14181F]/90 px-3 text-xs font-medium text-[#F4F2ED]/85 ring-1 ring-[#F4F2ED]/10 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline whitespace-nowrap">Settings</span>
              </button>
              <button
                type="button"
                aria-label="Backend files"
                onClick={() => setShowBackendFiles(true)}
                className="flex h-10 items-center gap-1.5 rounded-lg bg-[#14181F]/90 px-3 text-xs font-medium text-[#F4F2ED]/85 ring-1 ring-[#F4F2ED]/10 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span className="whitespace-nowrap">Backend</span>
              </button>
            </div>
          </header>

          {/* Centered Library Workspace */}
          <main className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col justify-center px-4 py-3 sm:px-6">
            <div
              className={`flex max-h-full min-h-0 flex-col overflow-hidden rounded-2xl bg-[#11151C]/95 p-4 ring-1 transition-colors sm:p-5 ${
                dragActive ? 'ring-[#E5A93C]' : 'ring-[#F4F2ED]/10'
              }`}
            >
              {/* Upload .zip or batch strip (quiet secondary studio control so Play stays primary) */}
              <button
                type="button"
                disabled={bundleLoading}
                onClick={handleTriggerImport}
                className="flex min-h-[50px] w-full shrink-0 items-center justify-between gap-3 rounded-xl bg-[#171C25] px-4 py-2.5 text-left text-[#F4F2ED] ring-1 ring-[#F4F2ED]/10 transition-colors hover:bg-[#1E242E] disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  {bundleLoading && !decodingId ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#E5A93C]" aria-hidden="true" />
                  ) : (
                    <FolderUp className="h-4 w-4 shrink-0 text-[#E5A93C]" aria-hidden="true" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">
                      {importProgress
                        ? `${importProgress.phase === 'reading' ? 'Reading' : 'Charting'} ${importProgress.currentTitle}`
                        : 'Upload .zip or batch'}
                    </div>
                    <div className="truncate text-xs text-[#F4F2ED]/55">
                      {dragActive
                        ? 'Drop files to save and preview'
                        : 'Drop .zip files or tap to add'}
                    </div>
                  </div>
                </div>
                {importProgress && importProgress.total > 0 && (
                  <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-[#E5A93C]">
                    {importProgress.current}/{importProgress.total}
                  </span>
                )}
              </button>

              {importProgress && (
                <div role="status" aria-live="polite" className="mt-2.5 h-1.5 w-full shrink-0 overflow-hidden rounded-full bg-[#1C222B]">
                  <div
                    className="h-full rounded-full bg-[#E5A93C] transition-[width] duration-150"
                    style={{
                      width: `${importProgress.total > 0 ? Math.min(100, Math.round((importProgress.current / importProgress.total) * 100)) : 25}%`,
                    }}
                  />
                </div>
              )}

              {importNotice && !bundleError && !bundleLoading && (
                <p role="status" className="mt-2.5 shrink-0 font-mono text-xs text-[#38B2AC]">
                  {importNotice}
                </p>
              )}

              {bundleError && (
                <p role="alert" className="mt-2.5 shrink-0 text-xs text-[#E05A47]">
                  {bundleError}
                </p>
              )}

              {/* Scrollable Track List: click row body to select & preview; click Play CTA to play level */}
              <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-0.5">
                {importedBundles.length > 0 && (
                  <section aria-label="Saved tracks" className="mb-4">
                    <div className="mb-1.5 flex items-center justify-between px-1 text-xs font-medium text-[#F4F2ED]/50">
                      <span>Saved tracks</span>
                      <span className="font-mono tabular-nums">{importedBundles.length}</span>
                    </div>
                    <div className="divide-y divide-[#F4F2ED]/6 overflow-hidden rounded-xl bg-[#0B0D10]/70">
                      {importedBundles.map((b) => {
                        const stemCount = SPATIAL_STEM_ORDER.filter((st) => b.song.stems[st].length > 0).length;
                        const isCurrent = songId === b.song.id;
                        const isDecodingThis = decodingId === b.song.id;
                        const isPreviewInactive = isCurrent && (previewPaused || muted);
                        return (
                          <div
                            key={b.song.id}
                            className={`flex min-h-[56px] items-center gap-1 pl-2.5 pr-1.5 transition-colors ${
                              isCurrent
                                ? 'bg-[#1B222D] ring-1 ring-inset ring-[#E5A93C]/45'
                                : 'hover:bg-[#161B23]'
                            }`}
                          >
                            <button
                              type="button"
                              disabled={bundleLoading}
                              data-preview-toggle={b.song.id}
                              aria-label={
                                isCurrent
                                  ? isPreviewInactive
                                    ? `Restart preview of ${b.song.title}`
                                    : `Pause preview of ${b.song.title}`
                                  : `Preview ${b.song.title}`
                              }
                              aria-pressed={isCurrent && !isPreviewInactive}
                              onClick={(e) => handlePreviewIconClick(e, b)}
                              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                                isCurrent
                                  ? isPreviewInactive
                                    ? 'bg-[#E5A93C]/20 text-[#E5A93C] ring-1 ring-[#E5A93C]/45 hover:bg-[#E5A93C]/30'
                                    : 'bg-[#E5A93C] text-[#0B0D10] hover:bg-[#F0B84D]'
                                  : 'bg-[#1B212B] text-[#F4F2ED]/65 hover:bg-[#232A36] hover:text-[#F4F2ED]'
                              }`}
                            >
                              {isDecodingThis ? (
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                              ) : isPreviewInactive ? (
                                <VolumeX className="h-4 w-4" aria-hidden="true" />
                              ) : (
                                <Volume2 className="h-4 w-4" aria-hidden="true" />
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={bundleLoading}
                              data-select-song={b.song.id}
                              aria-pressed={isCurrent}
                              onClick={() => handleRowSelectClick(b)}
                              className="flex min-h-[58px] min-w-0 flex-1 items-center px-1.5 py-2 sm:px-2.5 text-left disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#E5A93C]"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1.5">
                                  <span className="truncate text-sm font-semibold text-[#F4F2ED]">
                                    {b.song.title}
                                  </span>
                                  {isCurrent && (
                                    <span className="shrink-0 font-mono text-[10px] font-medium tracking-wide text-[#E5A93C] max-[389px]:hidden">
                                      {isDecodingThis
                                        ? 'Loading…'
                                        : previewPaused
                                          ? 'Paused'
                                          : muted
                                            ? 'Muted'
                                            : 'Preview'}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] tabular-nums leading-tight text-[#F4F2ED]/55">
                                  <span>{stemCount} stems</span>
                                  <span aria-hidden="true" className="text-[#F4F2ED]/25">·</span>
                                  <span>{Math.round(b.song.bpm)} bpm</span>
                                  <span aria-hidden="true" className="text-[#F4F2ED]/25">·</span>
                                  <span>{formatClock(b.song.duration)}</span>
                                </div>
                                <SongRecordLine song={b.song} records={records} bestMissed={bestMissesMap[b.song.id]} />
                              </div>
                            </button>

                            <button
                              type="button"
                              aria-label={`Stats and achievements for ${b.song.title}`}
                              title="Stats and achievements"
                              data-stats-song={b.song.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                e.currentTarget.blur();
                                setStatsSongId(b.song.id);
                              }}
                              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg sm:w-11 text-[#E5A93C]/80 transition-colors hover:bg-[#232A36] hover:text-[#E5A93C] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                            >
                              <Trophy className="h-4 w-4" aria-hidden="true" />
                            </button>

                            <button
                              type="button"
                              aria-label={`Play ${b.song.title}`}
                              data-play-song={b.song.id}
                              disabled={bundleLoading}
                              onClick={(e) => {
                                e.stopPropagation();
                                void playBundle(b);
                              }}
                              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg sm:w-11 text-[#F4F2ED]/75 transition-colors hover:bg-[#232A36] hover:text-[#F4F2ED] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                            >
                              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                            </button>

                            <button
                              type="button"
                              aria-label={`Delete ${b.song.title}`}
                              data-delete-song={b.song.id}
                              disabled={bundleLoading}
                              onClick={(e) => void handleDeleteTrack(e, b.song.id)}
                              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg sm:w-11 text-[#F4F2ED]/45 transition-colors hover:bg-[#2C1A19] hover:text-[#E05A47] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                <section aria-label="Built-in tracks">
                  <div className="mb-1.5 flex items-center justify-between px-1 text-xs font-medium text-[#F4F2ED]/50">
                    <span>{importedBundles.length > 0 ? 'Built-in tracks' : 'Tracks'}</span>
                    {!libraryReady && (
                      <span className="font-mono text-[11px] text-[#F4F2ED]/40">Loading library…</span>
                    )}
                  </div>
                  <div className="divide-y divide-[#F4F2ED]/6 overflow-hidden rounded-xl bg-[#0B0D10]/70">
                    {DEMO_SONGS.map((b) => {
                      const stemCount = SPATIAL_STEM_ORDER.filter((st) => b.song.stems[st].length > 0).length;
                      const isCurrent = songId === b.song.id;
                      const isPreviewInactive = isCurrent && (previewPaused || muted);
                      return (
                        <div
                          key={b.song.id}
                          className={`flex min-h-[56px] items-center gap-1 pl-2.5 pr-1.5 transition-colors ${
                            isCurrent
                              ? 'bg-[#1B222D] ring-1 ring-inset ring-[#E5A93C]/45'
                              : 'hover:bg-[#161B23]'
                          }`}
                        >
                          <button
                            type="button"
                            disabled={bundleLoading}
                            data-preview-toggle={b.song.id}
                            aria-label={
                              isCurrent
                                ? isPreviewInactive
                                  ? `Restart preview of ${b.song.title}`
                                  : `Pause preview of ${b.song.title}`
                                : `Preview ${b.song.title}`
                            }
                            aria-pressed={isCurrent && !isPreviewInactive}
                            onClick={(e) => handlePreviewIconClick(e, b)}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                              isCurrent
                                ? isPreviewInactive
                                  ? 'bg-[#E5A93C]/20 text-[#E5A93C] ring-1 ring-[#E5A93C]/45 hover:bg-[#E5A93C]/30'
                                  : 'bg-[#E5A93C] text-[#0B0D10] hover:bg-[#F0B84D]'
                                : 'bg-[#1B212B] text-[#F4F2ED]/65 hover:bg-[#232A36] hover:text-[#F4F2ED]'
                            }`}
                          >
                            {isPreviewInactive ? (
                              <VolumeX className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Volume2 className="h-4 w-4" aria-hidden="true" />
                            )}
                          </button>

                          <button
                            type="button"
                            disabled={bundleLoading}
                            data-select-song={b.song.id}
                            aria-pressed={isCurrent}
                            onClick={() => handleRowSelectClick(b)}
                            className="flex min-h-[58px] min-w-0 flex-1 items-center px-1.5 py-2 sm:px-2.5 text-left disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#E5A93C]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="truncate text-sm font-semibold text-[#F4F2ED]">
                                  {b.song.title}
                                </span>
                                {isCurrent && (
                                  <span className="shrink-0 font-mono text-[10px] font-medium tracking-wide text-[#E5A93C] max-[389px]:hidden">
                                    {previewPaused
                                      ? 'Paused'
                                      : muted
                                        ? 'Muted'
                                        : 'Preview'}
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-mono text-[11px] tabular-nums leading-tight text-[#F4F2ED]/55">
                                <span>{stemCount} stems</span>
                                <span aria-hidden="true" className="text-[#F4F2ED]/25">·</span>
                                <span>{Math.round(b.song.bpm)} bpm</span>
                                <span aria-hidden="true" className="text-[#F4F2ED]/25">·</span>
                                <span>{formatClock(b.song.duration)}</span>
                              </div>
                              <SongRecordLine song={b.song} records={records} bestMissed={bestMissesMap[b.song.id]} />
                            </div>
                          </button>

                          <button
                            type="button"
                            aria-label={`Stats and achievements for ${b.song.title}`}
                            title="Stats and achievements"
                            data-stats-song={b.song.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              e.currentTarget.blur();
                              setStatsSongId(b.song.id);
                            }}
                            className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg sm:w-11 text-[#E5A93C]/80 transition-colors hover:bg-[#232A36] hover:text-[#E5A93C] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                          >
                            <Trophy className="h-4 w-4" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            aria-label={`Play ${b.song.title}`}
                            data-play-song={b.song.id}
                            disabled={bundleLoading}
                            onClick={(e) => {
                              e.stopPropagation();
                              void playBundle(b);
                            }}
                            className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg sm:w-11 text-[#F4F2ED]/75 transition-colors hover:bg-[#232A36] hover:text-[#F4F2ED] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                          >
                            <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>

              {/* Single Dominant Primary CTA: launch active selected chart */}
              <button
                type="button"
                data-start="true"
                disabled={bundleLoading}
                onClick={() => void playBundle(bundleRef.current)}
                className="mt-4 flex min-h-[48px] w-full shrink-0 items-center justify-center gap-2.5 rounded-xl bg-[#F4F2ED] px-6 py-3 text-sm font-semibold text-[#0B0D10] transition-transform duration-150 hover:bg-white active:scale-[0.99] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
              >
                {decodingId && bundleLoading ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                )}
                <span className="truncate">
                  {decodingTitle ? `Preparing ${decodingTitle}…` : `Play · ${currentSong.title}`}
                </span>
              </button>
            </div>
          </main>

          <footer className="mx-auto w-full max-w-2xl shrink-0 px-4 pb-4 text-center sm:px-6">
            <p className="mb-1 text-[11px] text-[#E5A93C]/80">
              Switch stems, fill their meters, stack locks to multiply your score.
            </p>
            <p className="truncate font-mono text-[11px] text-[#F4F2ED]/48">
              <span className="sm:hidden">Tap any track to preview · Tap Play to start</span>
              <span className="hidden sm:inline">
                Click a track to preview · Hit Play to start · {laneCount === 4 ? 'D F J K' : 'D F Space J K'} · 1–5 Switch
              </span>
            </p>
          </footer>
        </div>
      )}

      {/* PAGE 2: GAMEPLAY LOOP HUD — compact top strip leaving entire highway unobstructed */}
      {phase !== 'title' && (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-20 flex flex-col gap-2 px-3 pt-2.5 sm:px-5 sm:pt-3">
          {/* Row 1: Back to songs + quiet track info + top-right controls (Restart, Pause/Resume toggle, Mute, Settings) */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                tabIndex={-1}
                aria-label="Back to songs"
                data-testid="hud-back"
                onClick={(e) => {
                  e.currentTarget.blur();
                  goToMenu();
                }}
                className="pointer-events-auto flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>

              <div className="flex min-w-0 items-center gap-2 text-xs text-[#F4F2ED]/75">
                <span className="truncate font-semibold text-[#F4F2ED]">{currentSong.title}</span>
                <span aria-hidden="true" className="text-[#F4F2ED]/30">·</span>
                <span ref={timeDisplayRef} className="font-mono tabular-nums text-[#F4F2ED]/65">
                  0:00
                </span>
                <span aria-hidden="true" className="hidden text-[#F4F2ED]/30 sm:inline">·</span>
                <span className="hidden font-mono tabular-nums text-[#F4F2ED]/50 sm:inline">
                  {scrollSpeed.toFixed(1)}×
                </span>
                {activeDucked && (
                  <>
                    <span aria-hidden="true" className="text-[#E05A47]/60">·</span>
                    <span className="font-mono text-[11px] font-medium text-[#E05A47]">ducked</span>
                  </>
                )}
              </div>
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                tabIndex={-1}
                aria-label="Restart"
                data-testid="hud-restart"
                onClick={(e) => {
                  e.currentTarget.blur();
                  restartGame();
                }}
                className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              </button>

              <button
                type="button"
                tabIndex={-1}
                disabled={phase === 'ended'}
                aria-label={phase === 'paused' ? 'Resume' : 'Pause'}
                aria-pressed={phase === 'paused'}
                data-testid="hud-pause-toggle"
                onClick={(e) => {
                  e.currentTarget.blur();
                  togglePauseResume();
                }}
                className={`flex h-10 w-10 items-center justify-center rounded-md transition-colors disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                  phase === 'paused'
                    ? 'bg-[#F4F2ED] text-[#0B0D10] hover:bg-white'
                    : 'bg-[#14181F]/90 text-[#F4F2ED]/80 hover:bg-[#1E242E] hover:text-[#F4F2ED]'
                }`}
              >
                {phase === 'paused' ? (
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                ) : (
                  <Pause className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label={muted ? 'Unmute audio' : 'Mute audio'}
                onClick={(e) => {
                  e.currentTarget.blur();
                  handleToggleMute();
                }}
                className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                {muted ? (
                  <VolumeX className="h-4 w-4 text-[#E05A47]" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-4 w-4" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label="Settings"
                data-testid="hud-settings"
                onClick={(e) => {
                  e.currentTarget.blur();
                  openSettings();
                }}
                className="flex h-10 w-10 items-center justify-center rounded-md bg-[#14181F]/90 text-[#F4F2ED]/80 transition-colors hover:bg-[#1E242E] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Row 2: Spatial Stem-Switcher Chips */}
          <div
            role="tablist"
            aria-label="Switch instrument stem"
            className="pointer-events-auto mx-auto grid w-full max-w-md grid-cols-5 gap-1.5"
          >
            {SPATIAL_STEM_ORDER.map((stem, idx) => {
              const exists = availableStems.includes(stem);
              if (!exists) {
                return <div key={stem} className="min-h-[40px]" aria-hidden="true" />;
              }
              const isSelected = activeStem === stem;
              const isStemDucked = duckedMap[stem];
              return (
                <button
                  key={stem}
                  type="button"
                  role="tab"
                  tabIndex={-1}
                  aria-selected={isSelected}
                  aria-label={`${STEM_LABELS[stem]}${isStemDucked ? ' (ducked)' : ''}`}
                  data-stem-chip={stem}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    handleSwitchStem(stem);
                  }}
                  className={`flex min-h-[40px] flex-col items-center justify-center rounded-md px-1 text-center transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                    isSelected
                      ? isStemDucked
                        ? 'bg-[#2C1A19] text-[#F4F2ED] ring-1 ring-[#E05A47]/80'
                        : 'bg-[#F4F2ED] text-[#0B0D10]'
                      : isStemDucked
                        ? 'bg-[#171920]/90 text-[#E05A47]/80 ring-1 ring-[#E05A47]/35 hover:text-[#E05A47]'
                        : 'bg-[#14181F]/90 text-[#F4F2ED]/70 hover:bg-[#1E242E] hover:text-[#F4F2ED]'
                  }`}
                >
                  <span
                    className={`whitespace-nowrap text-[11px] font-semibold leading-tight ${
                      isStemDucked && !isSelected ? 'line-through' : ''
                    }`}
                  >
                    {STEM_LABELS[stem]}
                  </span>
                  <span
                    className={`hidden font-mono text-[9px] leading-tight sm:block ${
                      isSelected && !isStemDucked ? 'text-[#0B0D10]/55' : 'text-[#F4F2ED]/35'
                    }`}
                  >
                    {idx + 1}
                  </span>
                  <span className="mt-0.5 block h-[3px] w-4/5 rounded-full bg-[#808890]/35">
                    <span
                      ref={(el) => {
                        meterRefs.current[stem] = el;
                        paintStemMeter(el, scorerRef.current, stem, Math.max(0, stateRef.current.songTime));
                      }}
                      className="block h-full w-0 rounded-full"
                    />
                  </span>
                </button>
              );
            })}
          </div>

          {/* Row 3: live score (hidden behind the results card once the song ends) */}
          <div className={phase === 'ended' ? 'hidden' : 'contents'}>
            <RunHud
              ref={(handle) => {
                hudRef.current = handle;
                if (handle && scorerRef.current) {
                  handle.update(scorerRef.current, Math.max(0, stateRef.current.songTime), bestPaceRef.current);
                }
              }}
            />
          </div>
        </div>
      )}

      {/* COUNTDOWN OVERLAY — start and resume, only when notes are already on the highway */}
      {phase === 'playing' && countdownDisplay !== null && (
        <div
          role="status"
          aria-live="polite"
          data-testid="start-countdown"
          className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center pb-16"
        >
          <div className="flex flex-col items-center gap-1 rounded-2xl bg-[#0B0D10]/88 px-7 py-4 ring-1 ring-[#F4F2ED]/12">
            <span className="font-mono text-[10px] font-medium uppercase tracking-[0.22em] text-[#E5A93C]">
              Get ready
            </span>
            <span className="font-display text-6xl font-bold leading-none tabular-nums text-[#F4F2ED] sm:text-7xl">
              {countdownDisplay}
            </span>
            <span className="mt-1 max-w-[15rem] text-center text-xs text-[#F4F2ED]/65">
              Fill a stem&apos;s meter to lock it. Every lock adds 1×.
            </span>
          </div>
        </div>
      )}

      {/* INLINE PAUSED CUE — keeps top bar & highway interactive so Pause/Resume toggle works directly */}
      {phase === 'paused' && !settingsOpen && (
        <div
          data-testid="paused-banner"
          className="pointer-events-none fixed inset-0 z-10 flex items-center justify-center pb-16"
        >
          <button
            type="button"
            onClick={resumeGame}
            className="pointer-events-auto flex items-center gap-3 rounded-2xl bg-[#0B0D10]/85 px-6 py-3.5 text-[#F4F2ED] ring-1 ring-[#F4F2ED]/15 backdrop-blur-[3px] transition-transform duration-150 hover:bg-[#14181F] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#F4F2ED] text-[#0B0D10]">
              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
            </span>
            <span className="text-left">
              <span className="block text-sm font-semibold">Paused</span>
              <span className="block font-mono text-[11px] text-[#F4F2ED]/55">
                Tap to resume
              </span>
            </span>
          </button>
        </div>
      )}

      {/* END-OF-SONG RESULTS */}
      {phase === 'ended' && runResult && !settingsOpen && (
        <ResultsScreen
          title={currentSong.title}
          result={runResult}
          bestMissed={summaryBest}
          inputOffsetMs={inputOffsetMs}
          onApplyOffset={handleChangeInputOffset}
          onMenu={goToMenu}
          onReplay={restartGame}
        />
      )}

      {/* SONG CARD — bests and achievements, readable without playing */}
      {phase === 'title' && statsBundle && (
        <SongStatsModal
          song={statsBundle.song}
          record={recordFor(records, statsBundle.song)}
          fewestMisses={bestMissesMap[statsBundle.song.id]}
          scrollSpeed={scrollSpeedFor(scrollPrefs, statsBundle.song)}
          playDisabled={bundleLoading}
          onPlay={() => {
            setStatsSongId(null);
            void playBundle(statsBundle);
          }}
          onClose={() => setStatsSongId(null)}
        />
      )}

      {/* SETTINGS MODAL — shared across Song Menu and Gameplay */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 px-5"
          onClick={closeSettings}
        >
          <div
            className="max-h-full w-full max-w-sm overflow-y-auto rounded-xl bg-[#13171E] p-6 ring-1 ring-[#F4F2ED]/12"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-5 flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold tracking-tight text-[#F4F2ED]">Settings</h2>
              <button
                type="button"
                aria-label="Close settings"
                onClick={closeSettings}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1D222B] text-[#F4F2ED]/75 hover:bg-[#252C37] hover:text-[#F4F2ED] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-5">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <label htmlFor="scroll-speed-input" className="font-medium text-[#F4F2ED]/85">
                    Scroll speed
                  </label>
                  <span className="font-mono tabular-nums text-[#E5A93C]">
                    {scrollSpeed.toFixed(1)}×
                  </span>
                </div>
                <input
                  id="scroll-speed-input"
                  type="range"
                  min="0.6"
                  max="2.2"
                  step="0.1"
                  value={scrollSpeed}
                  onChange={(e) => handleChangeScrollSpeed(parseFloat(e.target.value))}
                  className="console-slider"
                />
                <div data-testid="scroll-speed-info" className="text-[11px] leading-snug text-[#F4F2ED]/45">
                  <p>
                    {scrollPrefs.all !== null
                      ? 'Same speed for every song.'
                      : scrollPrefs.bySong[currentSong.id] !== undefined
                        ? `Your speed for “${currentSong.title}”, saved.`
                        : `Default for “${currentSong.title}”.`}{' '}
                    Song default: {songDefaultSpeed.toFixed(1)}× (from {Math.round(currentSong.bpm)} bpm).
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {scrollPrefs.all === null && scrollPrefs.bySong[currentSong.id] !== undefined && (
                      <button
                        type="button"
                        onClick={() => commitScrollPrefs(forgetSongSpeed(scrollPrefsRef.current, currentSong.id))}
                        className="min-h-[32px] rounded-md bg-[#1D222B] px-2.5 font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37]"
                      >
                        Reset to default
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={scrollPrefs.all !== null}
                      onClick={() =>
                        commitScrollPrefs({
                          ...scrollPrefsRef.current,
                          all: scrollPrefsRef.current.all === null ? scrollSpeed : null,
                        })
                      }
                      className="min-h-[32px] rounded-md bg-[#1D222B] px-2.5 font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37]"
                    >
                      {scrollPrefs.all === null
                        ? `Use ${scrollSpeed.toFixed(1)}× for every song`
                        : 'Go back to per-song speeds'}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-2 text-xs font-medium text-[#F4F2ED]/85">Lanes</div>
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0C0F14] p-1">
                  {([4, 5] as const).map((count) => {
                    const selected = laneCount === count;
                    return (
                      <button
                        key={count}
                        type="button"
                        onClick={() => handleChangeLaneCount(count)}
                        className={`min-h-[40px] rounded-md text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-[#E5A93C] ${
                          selected
                            ? 'bg-[#232934] text-[#F4F2ED]'
                            : 'text-[#F4F2ED]/55 hover:text-[#F4F2ED]'
                        }`}
                      >
                        {count} lanes
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <label htmlFor="input-offset-input" className="font-medium text-[#F4F2ED]/85">
                    Timing offset
                  </label>
                  <span className="font-mono tabular-nums text-[#E5A93C]">{inputOffsetMs} ms</span>
                </div>
                <input
                  id="input-offset-input"
                  type="range"
                  min="-150"
                  max="150"
                  step="5"
                  value={inputOffsetMs}
                  onChange={(e) => handleChangeInputOffset(parseInt(e.target.value, 10))}
                  className="console-slider"
                />
                <p className="text-[11px] text-[#F4F2ED]/45">
                  Raise it if you keep reading LATE (common with Bluetooth audio).
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={venueMotion}
                onClick={handleToggleVenueMotion}
                className="flex w-full items-center justify-between text-xs font-medium text-[#F4F2ED]/85"
              >
                Venue animation
                <span
                  className={`rounded-md px-3 py-1.5 font-semibold ${venueMotion ? 'bg-[#232934] text-[#F4F2ED]' : 'bg-[#0C0F14] text-[#F4F2ED]/55'}`}
                >
                  {venueMotion ? 'On' : 'Off'}
                </span>
              </button>

              <details className="text-[11px] leading-relaxed text-[#F4F2ED]/60">
                <summary className="cursor-pointer text-xs font-medium text-[#F4F2ED]/85">
                  How scoring works
                </summary>
                <p className="mt-1.5">
                  Pocket (±35 ms) 100 · Tight (±65 ms) 80 · Early or Late 50. Chords and sustains
                  pay extra.
                </p>
                <p className="mt-1">Streaks of 10, 25 and 50 raise the multiplier to ×4.</p>
                <p className="mt-1">
                  Clean hits fill a stem&apos;s meter and lock it for a while: +1× per locked stem,
                  and +2× more for the full band. A miss drops that stem&apos;s lock.
                </p>
              </details>
            </div>

            <div className="mt-6 flex flex-col gap-2">
              <button
                type="button"
                onClick={closeSettings}
                className="flex min-h-[44px] w-full items-center justify-center rounded-lg bg-[#F4F2ED] px-4 py-2.5 text-sm font-semibold text-[#0B0D10] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E5A93C]"
              >
                Done
              </button>
              {phase !== 'title' && (
                <button
                  type="button"
                  onClick={goToMenu}
                  className="flex min-h-[42px] w-full items-center justify-center rounded-lg bg-[#1D222B] px-3 py-2 text-xs font-semibold text-[#F4F2ED]/85 hover:bg-[#252C37] focus-visible:outline-2 focus-visible:outline-[#E5A93C]"
                >
                  Song menu
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {showBackendFiles && (
        <BackendFilesModal onClose={() => setShowBackendFiles(false)} />
      )}
    </div>
  );
}
