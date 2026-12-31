/**
 * Everything that belongs to the current run: engine state, countdown, held
 * pointers, the drill, the results, and the audio calls that go with them.
 *
 * The run state only changes here, through the named transitions
 * `launch`, `pause`, `resume`, `restart`, `toMenu` and `end`. React connects UI
 * events to them and re-renders from `view`.
 *
 * New per-run state goes in this file and is reset in `clearRun`.
 */
import { heardSongTime } from '../audio/outputLatency';
import type { StemAudioEngine } from '../audio/stemSynth';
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
  setLaneCount,
  setLanePressed,
  setScrollSpeed,
  shouldStartWithCountdown,
  switchStem,
} from '../game/engine';
import type { BestMissesResult } from '../game/meta/records';
import type { RunResult } from '../game/meta/runResult';
import {
  DRILL_LEAD_SEC,
  DRILL_RATES,
  DRILL_START_RATE,
  DrillSpot,
  PassResult,
  drillRange,
  drillSong,
  judgePass,
} from '../game/meta/practice';
import type { HighwayRenderer } from '../game/renderer';
import { finishTime } from '../game/songBounds';
import {
  EngineFeedbackEvent,
  EngineState,
  GamePhase,
  HighwaySong,
  LaneCount,
  SPATIAL_STEM_ORDER,
  StemId,
} from '../game/types';
import type { PlayableSongBundle, RealStemSongBundle } from '../model/bundle';

/** How long the last of the audio takes to fade when only silence would follow. */
export const END_FADE_SEC = 1.8;

export type Transition = 'launch' | 'pause' | 'resume' | 'restart' | 'toMenu' | 'end';
/** `drillPass` starts a drill loop again; `update` is any other visible change. */
export type SessionChange = Transition | 'drillPass' | 'update';

export interface DrillView {
  /** The one part being practiced. */
  stem: StemId;
  label: string;
  rate: number;
  pass: number;
  last: PassResult | null;
  /** Cleared at full speed: the loop waits for a choice. */
  done: boolean;
}

/** The running practice drill. `view` is the part React draws. */
export interface Drill extends DrillSpot {
  full: PlayableSongBundle;
  /** The whole chart at the tier played, and the slice of it that loops. */
  chart: HighwaySong;
  song: HighwaySong;
  hits: number;
  misses: number;
  strays: number;
  view: DrillView;
}

/** What React draws. Replaced, never edited, and only when something in it changes. */
export interface SessionView {
  readonly phase: GamePhase;
  readonly muted: boolean;
  /** The 3-2-1 numeral, or null when nothing is being counted. */
  readonly countdown: number | null;
  readonly drill: DrillView | null;
  readonly runResult: RunResult | null;
  readonly summaryBest: BestMissesResult | null;
  /** True for the short "song complete" beat before the summary. */
  readonly finale: boolean;
  /** Settings pauses a run, so it is part of the run. */
  readonly settingsOpen: boolean;
  readonly previewPaused: boolean;
}

export interface RunOutcomeView {
  result: RunResult | null;
  best: BestMissesResult | null;
}

export type SessionAudio = Pick<
  StemAudioEngine,
  | 'load'
  | 'isBundleReady'
  | 'decodeRealStems'
  | 'ensureContext'
  | 'unlockFromGesture'
  | 'start'
  | 'pause'
  | 'restart'
  | 'fadeOut'
  | 'setRate'
  | 'tick'
  | 'getSongTime'
  | 'getOutputLagSec'
  | 'getOutputLatencyMs'
  | 'setMuted'
  | 'setFocusMix'
  | 'setActiveStem'
  | 'setStemMuted'
  | 'playOverstrum'
>;

/**
 * What the session needs from the rest of the game: the player's settings, and
 * the things that draw, score and save.
 */
export interface SessionHost {
  arranged(bundle: PlayableSongBundle): HighwaySong;
  scrollSpeedFor(song: HighwaySong): number;
  speedAt(state: EngineState, time: number): number;
  geometry(): ReturnType<HighwayRenderer['getGeometry']> | undefined;
  inputOffsetMs(): number;
  latencySync(): boolean;
  isHidden(): boolean;
  /** A fresh scorer for a run from the top. */
  startScoring(): void;
  /** No run is being scored (menu, drill). */
  dropScoring(): void;
  dealScene(): void;
  /** Draws and scores what the engine decided. The audio side is handled here. */
  showEvents(events: EngineFeedbackEvent[], flushNow: boolean): void;
  showStems(): void;
  /** The song clock is about to move from `state.songTime` to `time`. */
  songAhead(state: EngineState, time: number): void;
  /** Scores and saves a finished run. Null when there was nothing to score. */
  judgeRun(ended: EngineState, finishAt: number): RunOutcomeView | null;
  drillCleared(drill: Drill): void;
}

export interface LaunchOptions {
  /** Practice this spot instead of playing the song. */
  spot?: DrillSpot;
  /** Decodes real stems. Resolves false when the launch should be abandoned. */
  decode?: (audio: SessionAudio, bundle: RealStemSongBundle) => Promise<boolean>;
}

/** True when the bundle has real audio that must be decoded before it can play. */
export function hasAudioToDecode(bundle: PlayableSongBundle): bundle is RealStemSongBundle {
  return (
    'audioBuffers' in bundle &&
    (Object.keys(bundle.audioBuffers).length > 0 || Object.keys(bundle.backingTracks ?? {}).length > 0)
  );
}

const NO_RESULTS = { runResult: null, summaryBest: null, finale: false } as const;

export class GameSession {
  private engine: EngineState;
  private countdownLeft = 0;
  /** Finger or mouse pointer id to the lane it went down on. */
  private readonly pointers = new Map<number, number>();
  private currentDrill: Drill | null = null;
  private clockHeld = false;
  private resumeAfterSettings = false;
  private audio: SessionAudio | null = null;
  private host!: SessionHost;
  private readonly listeners = new Set<(change: SessionChange) => void>();
  private snapshot: SessionView;

  constructor(initial: EngineState) {
    this.engine = initial;
    this.snapshot = {
      phase: initial.phase,
      muted: initial.muted,
      countdown: null,
      drill: null,
      ...NO_RESULTS,
      settingsOpen: false,
      previewPaused: false,
    };
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────

  connect(host: SessionHost): void {
    this.host = host;
  }

  /** Takes a new audio engine and puts `bundle` on it, stopped. */
  attachAudio(audio: SessionAudio, bundle: PlayableSongBundle): void {
    this.audio = audio;
    audio.load(bundle);
    audio.setMuted(this.engine.muted);
    audio.setFocusMix(false, this.engine.activeStem);
  }

  detachAudio(): void {
    this.audio = null;
  }

  subscribe = (listener: (change: SessionChange) => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  // ── Reading ────────────────────────────────────────────────────────────────

  get state(): EngineState {
    return this.engine;
  }

  get view(): SessionView {
    return this.snapshot;
  }

  getView = (): SessionView => this.snapshot;

  /** Seconds of countdown left; 0 when nothing is being counted. */
  get countdown(): number {
    return this.countdownLeft;
  }

  get drill(): Readonly<Drill> | null {
    return this.currentDrill;
  }

  // ── Transitions ────────────────────────────────────────────────────────────

  /**
   * Plays `bundle` from the top, or drills one spot of it. Decoded menu preview
   * buffers are reused, so hitting Play is usually instantaneous.
   */
  async launch(bundle: PlayableSongBundle, { spot, decode }: LaunchOptions = {}): Promise<void> {
    this.clearRun();
    this.closeSettingsDialog();
    this.endDrill();

    const audio = this.audio;
    if (audio) {
      const ready = audio.isBundleReady(bundle);
      // Always load: Play can be pressed on a song that was never previewed, while
      // the engine still holds whichever song was previewed last.
      audio.pause();
      audio.load(bundle);
      audio.unlockFromGesture();

      if (!ready && decode && hasAudioToDecode(bundle)) {
        this.engine = this.freshState(bundle);
        this.publish('update');
        if (!(await decode(audio, bundle))) return;
        // Settings and the menu stay usable during a decode.
        this.clearRun();
        this.closeSettingsDialog();
      }
      // Returning to the tab mid-decode can restart the preview; silence it first.
      audio.pause();
    }

    // Built after the decode, so a tier or lane change made while waiting counts.
    const base = this.freshState(bundle);
    this.patch({ previewPaused: false });
    this.engine = base;

    if (spot) this.startDrill(bundle, this.host.arranged(bundle), spot);
    else this.run(base, 'launch');

    // The tab can be left while a song decodes; do not play to nobody.
    if (this.host.isHidden()) this.pause();
  }

  pause(): void {
    const s = this.engine;
    if (s.phase !== 'playing') return;
    this.countdownLeft = 0;
    this.pointers.clear();
    this.audio?.pause();
    this.engine = clearAllPressedLanes({ ...s, phase: 'paused' });
    this.publish('pause', { countdown: null });
  }

  resume(): void {
    const s = this.engine;
    // A cleared drill waits for one of its own buttons.
    if (s.phase !== 'paused' || this.currentDrill?.view.done) return;
    this.engine = { ...s, phase: 'playing' };

    // Paused before the music began, or notes are already on the road.
    if (s.songTime < 0 || this.notesOnRoad(s)) {
      this.holdForCountdown();
    } else {
      this.countdownLeft = 0;
      this.patch({ countdown: null });
      this.audio?.start(s.songTime);
    }
    this.publish('resume');
  }

  togglePause(): void {
    if (this.engine.phase === 'playing') this.pause();
    else this.resume();
  }

  restart(): void {
    this.clearRun();
    this.closeSettingsDialog();
    const drill = this.currentDrill;
    if (drill) {
      this.setDrillView({ ...drill.view, done: false });
      this.beginPass('restart');
      return;
    }
    this.audio?.restart();
    this.run(resetSongRuntime(this.engine), 'restart');
  }

  /** Leaves the run, with `bundle` previewing behind the menu. */
  toMenu(bundle: PlayableSongBundle): void {
    this.clearRun();
    this.closeSettingsDialog();
    this.endDrill();
    this.patch({ previewPaused: false });
    this.putOnMenu(bundle);

    const audio = this.audio;
    if (audio) {
      audio.pause();
      audio.restart();
      audio.setFocusMix(false, this.engine.activeStem);
      audio.start(0);
    }
    this.publish('toMenu');
  }

  /** The music is over: close the engine, score and save the run, show the wrap-up. */
  end(finishAt: number, wrapped = false): void {
    const s = this.engine;
    if (s.phase !== 'playing') return;
    if (wrapped || finishAt >= s.song.duration) this.audio?.pause();
    else this.audio?.fadeOut(END_FADE_SEC);
    this.clearRun();

    const { state, events } = finalizeSongEnd(s, finishAt);
    this.engine = state;
    this.applyEvents(events, false);
    const outcome = this.host.judgeRun(this.engine, finishAt);
    this.publish(
      'end',
      outcome ? { runResult: outcome.result, summaryBest: outcome.best, finale: true } : {}
    );
  }

  // ── The menu ───────────────────────────────────────────────────────────────

  /**
   * Chooses `bundle` on the menu. Returns the audio engine so the caller can
   * decode it, and whether the preview can start at once.
   */
  select(bundle: PlayableSongBundle, fromGesture: boolean) {
    this.clearRun();
    this.endDrill();
    this.patch({ previewPaused: false });
    this.putOnMenu(bundle);
    this.publish('update');

    const audio = this.audio;
    if (!audio) return null;
    audio.pause();
    audio.load(bundle);
    audio.setFocusMix(false, this.engine.activeStem);
    if (fromGesture) audio.unlockFromGesture();
    return { audio, ready: !hasAudioToDecode(bundle) || audio.isBundleReady(bundle) };
  }

  startPreview(): void {
    if (this.engine.phase === 'title' && !this.snapshot.previewPaused) this.audio?.start(0);
  }

  /** The preview button of the song already selected. */
  togglePreview(): void {
    // The menu lingers while it animates away; its button must not restart a run's audio.
    if (this.engine.phase !== 'title') return;
    const audio = this.audio;
    if (!this.snapshot.previewPaused && !this.engine.muted) {
      audio?.pause();
      this.publish('update', { previewPaused: true });
      return;
    }
    if (this.engine.muted) this.toggleMute();
    if (audio) {
      audio.unlockFromGesture();
      audio.pause();
      audio.restart();
      audio.start(0);
    }
    this.publish('update', { previewPaused: false });
  }

  /** Swaps the chart behind the menu (a tier pick). The audio preview carries on. */
  showChart(song: HighwaySong): void {
    const s = this.engine;
    if (s.phase !== 'title') return;
    this.engine = { ...createInitialState(song, s.laneCount, s.scrollSpeed), muted: s.muted };
    this.publish('update');
  }

  // ── The tab ────────────────────────────────────────────────────────────────

  hide(): void {
    this.releaseAll();
    if (this.engine.phase === 'playing') this.pause();
    else if (this.engine.phase === 'title') this.audio?.pause();
  }

  show(): void {
    if (this.engine.phase === 'title' && !this.snapshot.previewPaused) this.audio?.start();
  }

  // ── Dialogs and settings ───────────────────────────────────────────────────

  openSettings(): void {
    const wasPlaying = this.engine.phase === 'playing';
    if (wasPlaying) this.pause();
    this.resumeAfterSettings = wasPlaying;
    this.publish('update', { settingsOpen: true });
  }

  closeSettings(): void {
    const resume = this.resumeAfterSettings && this.engine.phase === 'paused';
    this.dismissSettings();
    if (resume) this.resume();
  }

  /** Closes settings without resuming, for moving on to another dialog. */
  dismissSettings(): void {
    this.closeSettingsDialog();
    this.publish('update');
  }

  endFinale(): void {
    this.publish('update', { finale: false });
  }

  toggleMute(): void {
    const muted = !this.engine.muted;
    this.engine = { ...this.engine, muted };
    this.audio?.setMuted(muted);
    this.publish('update');
  }

  setScrollSpeed(speed: number): void {
    this.engine = setScrollSpeed(this.engine, speed);
    this.publish('update');
  }

  setLaneCount(count: LaneCount): void {
    this.pointers.clear();
    this.engine = setLaneCount(this.engine, count);
    this.publish('update');
  }

  setInputOffset(ms: number): void {
    // The calibration is real time; a drill clock runs slower.
    const rate = this.currentDrill?.view.rate ?? 1;
    this.engine = { ...this.engine, inputOffsetSec: (ms / 1000) * rate };
  }

  unlockAudio(): void {
    this.audio?.unlockFromGesture();
  }

  outputLatencyMs(): number | undefined {
    return this.audio?.getOutputLatencyMs();
  }

  // ── Playing ────────────────────────────────────────────────────────────────

  switchStem(stem: StemId): void {
    const { state, events } = switchStem(this.engine, stem);
    if (state === this.engine && events.length === 0) return;
    this.engine = state;
    this.applyEvents(events, true);
    this.publish('update');
  }

  pointerDown(pointerId: number, lane: number, eventMs: number): void {
    if (this.engine.phase !== 'playing') return;
    this.pointers.set(pointerId, lane);
    this.laneDown(lane, eventMs);
  }

  pointerUp(pointerId: number, eventMs: number): void {
    const lane = this.pointers.get(pointerId);
    if (lane === undefined) return;
    this.pointers.delete(pointerId);
    // Another finger is still on the lane.
    for (const other of this.pointers.values()) if (other === lane) return;
    this.laneUp(lane, eventMs);
  }

  laneDown(lane: number, eventMs: number): void {
    const s = this.engine;
    if (s.phase !== 'playing') return;
    // Counting back in: note the finger (to pick a sustain up again), judge nothing.
    if (this.countdownLeft > 0) {
      this.engine = setLanePressed(s, lane, true);
      return;
    }
    const { state, events } = handleLanePress(s, lane, this.liveSongTime(eventMs));
    this.engine = state;
    this.applyEvents(events, true);
  }

  /** A key coming up. Only releases what was actually pressed. */
  keyUp(lane: number, eventMs: number): void {
    // The Space that resumes a paused 5-lane run must not drop the sustain
    // waiting in the middle lane.
    if (this.engine.pressedLanes[lane]) this.laneUp(lane, eventMs);
  }

  /** Every finger is gone (lost focus). */
  releaseAll(): void {
    this.pointers.clear();
    if (this.engine.pressedLanes.some(Boolean)) this.engine = clearAllPressedLanes(this.engine);
  }

  /** One animation frame. */
  step(dt: number): void {
    const s = this.engine;
    if (s.phase === 'title') {
      this.audio?.tick();
      return;
    }
    if (s.phase !== 'playing' || !this.audio) return;
    this.clockHeld = false;
    if (this.countdownLeft > 0) this.stepCountdown(dt);
    else if (s.songTime < 0) this.stepLeadIn(dt);
    else this.stepSong();
  }

  /** How fast the drawn clock is moving right now: 0 while anything holds it. */
  clockRate(): number {
    return this.engine.phase === 'playing' && this.countdownLeft <= 0 && !this.clockHeld
      ? (this.currentDrill?.view.rate ?? 1)
      : 0;
  }

  // ── Drill ──────────────────────────────────────────────────────────────────

  changeDrillSpeed(step: 1 | -1): void {
    const drill = this.currentDrill;
    if (!drill) return;
    const rate = DRILL_RATES[DRILL_RATES.indexOf(drill.view.rate) + step];
    if (rate === undefined) return;
    this.setDrillView({ ...drill.view, rate, done: false });
    this.beginPass('drillPass');
  }

  private startDrill(bundle: PlayableSongBundle, chart: HighwaySong, spot: DrillSpot): void {
    const { stem } = spot;
    const section = drillRange(chart, spot.section, stem);
    const view: DrillView = {
      stem,
      label: section.label,
      rate: DRILL_START_RATE,
      pass: 1,
      last: null,
      done: false,
    };
    this.currentDrill = {
      stem,
      section,
      full: bundle,
      chart,
      song: drillSong(chart, section, stem),
      hits: 0,
      misses: 0,
      strays: 0,
      view,
    };
    this.patch({ ...NO_RESULTS, drill: view });
    this.beginPass('launch');
  }

  /** Starts (or restarts) one loop of the drill on a fresh copy of the section. */
  private beginPass(change: SessionChange): void {
    const drill = this.currentDrill;
    const audio = this.audio;
    if (!drill || !audio) return;
    const { stem } = drill;
    const { rate } = drill.view;
    const startTime = drill.section.start - DRILL_LEAD_SEC * rate;
    drill.hits = 0;
    drill.misses = 0;
    drill.strays = 0;
    this.clearRun();
    this.engine = {
      ...createInitialState(
        drill.song,
        this.engine.laneCount,
        this.host.scrollSpeedFor(drill.full.song)
      ),
      phase: 'playing',
      activeStem: stem,
      muted: this.engine.muted,
      songTime: startTime,
      inputOffsetSec: (this.host.inputOffsetMs() / 1000) * rate,
    };
    audio.pause();
    audio.restart();
    audio.setRate(rate);
    audio.setFocusMix(true, stem);
    // Before 0:00 the lead-in step starts the audio.
    if (startTime >= 0) audio.start(startTime);
    this.host.dropScoring();
    this.publish(change);
  }

  /** A loop of the drill is over: go again, or stop because it is cleared. */
  private finishPass(): void {
    const drill = this.currentDrill;
    if (!drill) return;
    const result = judgePass(drill.view.rate, drill.hits, drill.misses, drill.strays);
    this.setDrillView({
      ...drill.view,
      rate: result.rate,
      pass: drill.view.pass + 1,
      last: result,
      done: result.cleared,
    });
    if (!result.cleared) {
      this.beginPass('drillPass');
      return;
    }
    this.pause();
    this.host.drillCleared(drill);
  }

  private endDrill(): void {
    this.currentDrill = null;
    this.patch({ drill: null });
    this.audio?.setRate(1);
  }

  private setDrillView(view: DrillView): void {
    this.currentDrill!.view = view;
    this.patch({ drill: view });
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** Drops everything that must not leak from one screen into the next. */
  private clearRun(): void {
    this.countdownLeft = 0;
    this.pointers.clear();
    this.clockHeld = false;
    this.patch({ countdown: null });
  }

  private closeSettingsDialog(): void {
    this.resumeAfterSettings = false;
    this.patch({ settingsOpen: false });
  }

  /** A new engine state for `bundle` with the player's tier, speed, lanes and mute. */
  private freshState(bundle: PlayableSongBundle): EngineState {
    const next = createInitialState(
      this.host.arranged(bundle),
      this.engine.laneCount,
      this.host.scrollSpeedFor(bundle.song)
    );
    next.muted = this.engine.muted;
    return next;
  }

  /** Puts `bundle` on the highway behind the menu, ready from the top. */
  private putOnMenu(bundle: PlayableSongBundle): void {
    this.engine = this.freshState(bundle);
    this.patch(NO_RESULTS);
    this.host.dealScene();
    this.host.dropScoring();
  }

  /** Starts a scored run from the top on the chart in `base`. */
  private run(base: EngineState, change: SessionChange): void {
    const geometry = this.host.geometry();
    const useCountdown = shouldStartWithCountdown(
      base.song,
      base.activeStem,
      this.host.speedAt(base, 0),
      geometry?.perspectiveRatio,
      geometry?.lookaheadScale
    );
    this.engine = {
      ...base,
      phase: 'playing',
      songTime: useCountdown ? 0 - getStartLeadInSec(base.song) : 0,
      inputOffsetSec: this.host.inputOffsetMs() / 1000,
    };
    this.patch(NO_RESULTS);
    if (useCountdown) this.holdForCountdown();
    this.host.startScoring();
    this.audio?.setFocusMix(true, base.activeStem);
    if (!useCountdown) this.audio?.start(0);
    this.publish(change);
  }

  /** Holds the chart and audio for a 3-2-1. */
  private holdForCountdown(): void {
    this.countdownLeft = COUNTDOWN_SECONDS;
    this.patch({ countdown: COUNTDOWN_SECONDS });
    this.audio?.ensureContext();
  }

  private notesOnRoad(s: EngineState): boolean {
    const geometry = this.host.geometry();
    return hasVisibleNotesForCountdown(
      s.song,
      s.activeStem,
      s.songTime,
      this.host.speedAt(s, s.songTime),
      s.stems[s.activeStem].noteStatus,
      geometry?.perspectiveRatio,
      geometry?.lookaheadScale
    );
  }

  /** Holds highway and audio frozen at songTime while 3 -> 2 -> 1 counts down. */
  private stepCountdown(dt: number): void {
    this.countdownLeft = Math.max(0, this.countdownLeft - dt);
    if (this.countdownLeft > 0) {
      const count = Math.min(COUNTDOWN_SECONDS, Math.max(1, Math.ceil(this.countdownLeft)));
      this.publish('update', { countdown: count });
      return;
    }
    // Before 0:00 the lead-in step starts the audio.
    if (this.engine.songTime >= 0) this.audio?.start(this.engine.songTime);
    this.publish('update', { countdown: null });
  }

  /** Short silent run-up after a start countdown (see getStartLeadInSec). */
  private stepLeadIn(dt: number): void {
    const rate = this.currentDrill?.view.rate ?? 1;
    const nextTime = Math.min(0, this.engine.songTime + dt * rate);
    if (nextTime >= 0) this.audio?.start(0);
    this.advanceTo(nextTime);
  }

  /** Follows the audio clock and ends the song (or drill pass) when it is over. */
  private stepSong(): void {
    const s = this.engine;
    const tick = this.audio!.tick();
    const lag = this.outputLagSec();
    const heard = heardSongTime(s.songTime, tick.songTime, lag);
    this.clockHeld = lag > 0 && tick.songTime - lag < s.songTime - 0.001;
    this.host.songAhead(s, heard);
    // Usually the end of the file; earlier when only silence is left.
    const finishAt = finishTime(s.song);
    const drill = this.currentDrill;
    if (drill && (tick.wrapped || heard >= Math.min(drill.section.end + 0.3, finishAt))) {
      // A drill loops instead of ending, and is never scored or recorded.
      this.finishPass();
    } else if (tick.wrapped || heard >= finishAt) {
      this.end(finishAt, tick.wrapped);
    } else {
      this.advanceTo(heard);
    }
  }

  private advanceTo(time: number): void {
    const { state, events } = advancePlayback(this.engine, time);
    this.engine = state;
    if (events.length > 0) this.applyEvents(events, false);
  }

  private outputLagSec(): number {
    return this.host.latencySync() ? (this.audio?.getOutputLagSec() ?? 0) : 0;
  }

  /**
   * Tap time straight from the audio clock, not the last animation frame.
   * `eventMs` is when the finger or key moved, which can be before the handler runs.
   */
  private liveSongTime(eventMs: number): number {
    const { songTime } = this.engine;
    if (songTime < 0 || this.countdownLeft > 0 || !this.audio) return songTime;
    const now = heardSongTime(songTime, this.audio.getSongTime(), this.outputLagSec());
    const live = now > songTime && now - songTime < 0.1 ? now : songTime;
    const waited = (performance.now() - eventMs) / 1000;
    // Ignore timestamps from another time base.
    if (!(waited > 0 && waited < 0.1) || this.clockHeld) return live;
    return live - waited * (this.currentDrill?.view.rate ?? 1);
  }

  private laneUp(lane: number, eventMs: number): void {
    const { state, events } = handleLaneRelease(this.engine, lane, this.liveSongTime(eventMs));
    this.engine = state;
    this.applyEvents(events, true);
  }

  /** Sends what the engine decided to the drill count, the screen and the mix. */
  private applyEvents(events: EngineFeedbackEvent[], flushNow: boolean): void {
    this.countDrill(events);
    this.host.showEvents(events, flushNow);

    let mixDirty = false;
    for (const ev of events) {
      if (ev.type === 'empty_tap') {
        if (!ev.overstrum) continue;
        this.audio?.playOverstrum();
      } else if (ev.type === 'switch') {
        this.audio?.setActiveStem(ev.stem);
      }
      // No sound of its own on a hit: as in Guitar Hero, hearing your part is the reward.
      mixDirty = true;
    }
    if (!mixDirty) return;
    // The mix always mirrors engine state: cut on a mistake, back on the next hit.
    for (const stem of SPATIAL_STEM_ORDER) {
      this.audio?.setStemMuted(stem, this.engine.stems[stem].ducked);
    }
    this.host.showStems();
  }

  private countDrill(events: EngineFeedbackEvent[]): void {
    const drill = this.currentDrill;
    if (!drill) return;
    for (const ev of events) {
      if (ev.type === 'hit' || ev.type === 'hold_start') drill.hits += 1;
      else if (ev.type === 'miss' && !ev.stale) drill.misses += 1;
      // Warming up before the first note is not a mistake.
      else if (ev.type === 'empty_tap' && ev.overstrum && ev.songTime >= drill.section.start + 0.3) {
        drill.strays += 1;
      }
    }
  }

  /** Updates the view without telling anyone; the transition publishes once. */
  private patch(changes: Partial<SessionView>): boolean {
    const next = {
      ...this.snapshot,
      ...changes,
      phase: this.engine.phase,
      muted: this.engine.muted,
    };
    const keys = Object.keys(next) as (keyof SessionView)[];
    if (keys.every((key) => next[key] === this.snapshot[key])) return false;
    this.snapshot = next;
    return true;
  }

  private publish(change: SessionChange, changes: Partial<SessionView> = {}): void {
    const changed = this.patch(changes);
    // A countdown frame that shows the same numeral is not news.
    if (change === 'update' && !changed && 'countdown' in changes) return;
    for (const listener of this.listeners) listener(change);
  }
}
