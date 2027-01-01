/**
 * Multi-stem Web Audio engine with a dedicated GainNode per stem, so a miss cuts
 * ONLY the missed instrument in real time.
 *
 * This file is the transport (load, play, pause, tick). The parts it drives live
 * in ./engine/.
 */
import type { StemId } from '../game/types';
import { isDemoBundle } from './engine/bundles';
import type { PlayableSongBundle, RealStemSongBundle } from '../model/bundle';
import * as decodeCache from './engine/decodeCache';
import { motionForBuffers, motionForEvents } from './motion/motionSource';
import type { StemMotionSet } from '../model/stemMotion';
import { StemMixer } from './engine/mixer';
import { playClank } from './engine/overstrum';
import { perfSeconds, SongClock } from './engine/songClock';
import { StemPlayer } from './engine/stemPlayer';
import { SynthScheduler } from './engine/synthScheduler';
import { createNoiseBuffer } from './engine/synthVoices';
import { OutputLatencyTracker } from './outputLatency';

/** Two thumbs landing together make one clank. */
const OVERSTRUM_COOLDOWN_SEC = 0.09;

export class StemAudioEngine {
  static evictTrack(songId: string): void {
    decodeCache.evictTrack(songId);
  }

  static clearCache(): void {
    decodeCache.clearCache();
  }

  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private readonly mixer = new StemMixer();
  private readonly clock = new SongClock();
  private readonly stems = new StemPlayer();
  private readonly synth = new SynthScheduler();
  private readonly latency = new OutputLatencyTracker();

  private bundle: PlayableSongBundle | null = null;
  private decodeToken = 0;
  private running = false;
  private loopCount = 0;
  private lastOverstrumAt = -1;

  // ── Context ────────────────────────────────────────────────────────────────

  ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
      this.mixer.attach(this.ctx);
      this.noiseBuffer = createNoiseBuffer(this.ctx);
    }

    // Not just 'suspended': iOS reports 'interrupted' after a call or Siri.
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlockFromGesture(): void {
    if (this.ctx && this.ctx.state !== 'running') {
      if (this.running && !this.clock.usingCtxClock) {
        this.clock.anchorToPerf(this.clock.pausedSongTime);
      }
      void this.ctx.resume().catch(() => {});
    } else if (!this.ctx) {
      this.ensureContext();
    }
  }

  dispose(): void {
    this.running = false;
    this.silence();
    this.mixer.detach();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }

  // ── Loading ────────────────────────────────────────────────────────────────

  isBundleReady(bundle: PlayableSongBundle): boolean {
    if (isDemoBundle(bundle)) return true;
    if (decodeCache.hasTrack(bundle.song.id)) return true;
    return this.bundle?.song.id === bundle.song.id && this.stems.hasAudio();
  }

  /** Makes `bundle` the current song, stopped at 0:00. */
  load(bundle: PlayableSongBundle): void {
    this.silence();
    this.mixer.cancelFade();
    this.running = false;
    this.decodeToken += 1;
    const sameSong = this.bundle?.song.id === bundle.song.id;
    this.bundle = bundle;

    decodeCache.setWantedSong(bundle.song.id);
    const cached = decodeCache.getCachedTrack(bundle.song.id);
    if (cached) this.stems.setTrack(cached);
    else if (!sameSong) this.stems.clearTrack();

    this.synth.load(isDemoBundle(bundle) ? bundle.synthEvents : []);
    this.clock.rate = 1;
    this.clock.usingCtxClock = false;
    this.clock.rewind(this.ctx);
    this.loopCount = 0;
    this.mixer.resetStemGains();
  }

  /**
   * Decodes the real stems (.mp3 / .flac / .wav) and optional backing tracks.
   * One song decodes at a time and a superseded one is abandoned, so rapid switching
   * across tracks stays responsive; repeat requests share the in-flight promise or
   * the cache.
   */
  async decodeRealStems(bundle: RealStemSongBundle): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const token = this.decodeToken;

    const track = await decodeCache.loadDecodedTrack(ctx, bundle);
    if (!track || token !== this.decodeToken) return;
    this.stems.setTrack(track);

    if (this.running && ctx.state === 'running') {
      const songTime = Math.min(bundle.song.duration, this.clock.pausedSongTime);
      this.startStems(ctx, Math.max(0, songTime));
    }
  }

  // ── Transport ──────────────────────────────────────────────────────────────

  start(fromSongTime = this.clock.pausedSongTime): void {
    this.mixer.cancelFade();
    const ctx = this.ensureContext();
    if (!this.bundle) return;
    this.running = true;
    this.clock.pausedSongTime = fromSongTime;
    // Anything already queued is about to be scheduled again from the new position.
    this.synth.silence();
    this.synth.seek(fromSongTime);
    this.clock.anchorToPerf(fromSongTime);

    if (ctx && ctx.state === 'running') {
      this.followAudioClock(ctx, fromSongTime);
    } else {
      this.clock.usingCtxClock = false;
    }
  }

  pause(): void {
    if (!this.running) return;
    this.silence();
    this.mixer.cancelFade();
    if (this.bundle) {
      const duration = this.bundle.song.duration;
      this.clock.pausedSongTime = Math.max(0, Math.min(duration, this.getSongTime()));
    }
    this.running = false;
  }

  /** Stops and returns to 0:00. Call start() to play again. */
  restart(): void {
    this.silence();
    this.mixer.cancelFade();
    this.running = false;
    this.clock.rewind(this.ctx);
    this.loopCount = 0;
    this.synth.rewind();
    this.mixer.resetStemGains();
  }

  /**
   * Tape-style speed: real stems drop in pitch when slowed, synth demos only
   * slow down. load() puts it back to 1.
   */
  setRate(rate: number): void {
    const next = Math.max(0.5, Math.min(1, rate));
    if (next === this.clock.rate) return;
    const wasRunning = this.running;
    this.pause();
    this.clock.rate = next;
    if (wasRunning) this.start();
  }

  /** Lets the last of the song ring away, then stops. For ending before the file does. */
  fadeOut(seconds: number): void {
    if (!this.ctx || !this.running || !this.clock.usingCtxClock) {
      this.pause();
      return;
    }
    this.mixer.fadeOut(seconds, () => this.pause());
  }

  // ── Position ───────────────────────────────────────────────────────────────

  /** Live song position for judging a tap (no side effects, unlike tick()). */
  getSongTime(): number {
    return this.running ? this.clock.read(this.ctx) : this.clock.pausedSongTime;
  }

  /**
   * How far the song position reads ahead of what is being heard, in song
   * seconds. 0 while the audio clock is not driving.
   */
  getOutputLagSec(): number {
    if (!this.running || !this.clock.usingCtxClock || !this.ctx) return 0;
    return this.latency.read(this.ctx, performance.now()) * this.clock.rate;
  }

  /** The same figure in real milliseconds, for the settings panel. */
  getOutputLatencyMs(): number {
    return this.ctx ? Math.round(this.latency.read(this.ctx, performance.now()) * 1000) : 0;
  }

  /**
   * Returns current songTime and whether a seamless loop wrapped this tick.
   * Uses the Web Audio clock when running, with a monotonic fallback when suspended.
   */
  tick(): { songTime: number; wrapped: boolean; loopCount: number } {
    if (!this.bundle) return { songTime: 0, wrapped: false, loopCount: 0 };
    if (!this.running) {
      const songTime = this.clock.pausedSongTime;
      return { songTime, wrapped: false, loopCount: this.loopCount };
    }

    const duration = this.bundle.song.duration;
    // The context, only while it can actually make sound.
    const live = this.ctx && this.ctx.state === 'running' ? this.ctx : null;
    this.syncClockSource(live, duration);

    const { clock } = this;
    const elapsed = live
      ? Math.max(0, live.currentTime - clock.anchorCtxTime)
      : perfSeconds() - clock.anchorPerfTime;
    let songTime = elapsed * clock.rate;

    const wrapped = songTime >= duration;
    if (wrapped) {
      songTime %= duration;
      this.wrapLoop(live, songTime, duration);
    }

    // The lookahead scheduler only has notes for synth demo songs.
    if (live && isDemoBundle(this.bundle)) {
      this.synth.scheduleAhead({
        ctx: live,
        mixer: this.mixer,
        noise: this.noiseBuffer,
        songTime,
        rate: clock.rate,
        anchorCtxTime: clock.anchorCtxTime,
      });
    }

    clock.pausedSongTime = songTime;
    return { songTime, wrapped, loopCount: this.loopCount };
  }

  // ── Mix ────────────────────────────────────────────────────────────────────

  setMuted(muted: boolean): void {
    this.mixer.setMuted(muted);
  }

  setFocusMix(enabled: boolean, activeStem?: StemId): void {
    this.mixer.setFocusMix(enabled, activeStem);
  }

  setActiveStem(stem: StemId): void {
    this.mixer.setActiveStem(stem);
  }

  setStemMuted(stem: StemId, muted: boolean): void {
    this.mixer.setStemMuted(stem, muted);
  }

  resetStemGains(): void {
    this.mixer.resetStemGains();
  }

  /**
   * Played only for a wrong tap; a note that simply goes by is silent, as in
   * Guitar Hero.
   */
  playOverstrum(): void {
    const ctx = this.ctx;
    const output = this.mixer.output;
    if (!ctx || ctx.state !== 'running' || !output || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    if (now - this.lastOverstrumAt < OVERSTRUM_COOLDOWN_SEC) return;
    this.lastOverstrumAt = now;
    playClank(ctx, output, this.noiseBuffer, now);
  }

  // ── Stage motion ───────────────────────────────────────────────────────────

  /**
   * Loudness and hits of the loaded song's parts, for the stage to move with.
   * Null before there is anything to listen to. Cheap enough to ask every frame.
   */
  stemMotion(): StemMotionSet | null {
    const bundle = this.bundle;
    if (!bundle) return null;
    if (isDemoBundle(bundle)) return motionForEvents(bundle.synthEvents);
    return this.stems.hasAudio() ? motionForBuffers(this.stems.decodedStems) : null;
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /** Stops the stem sources and any synth notes. */
  private silence(): void {
    this.stems.stop();
    this.synth.silence();
  }

  private playsRealAudio(): boolean {
    return this.bundle !== null && !isDemoBundle(this.bundle) && this.stems.hasAudio();
  }

  private startStems(ctx: AudioContext, fromSongTime: number): void {
    const startAt = this.stems.start(ctx, this.mixer, fromSongTime, this.clock.rate);
    this.clock.anchorToCtx(startAt, fromSongTime);
  }

  /** Ties the clock to the audio context, starting the stems if there are any. */
  private followAudioClock(ctx: AudioContext, fromSongTime: number): void {
    if (this.playsRealAudio()) this.startStems(ctx, fromSongTime);
    else this.clock.anchorToCtx(ctx.currentTime, fromSongTime);
    this.clock.usingCtxClock = true;
  }

  /** Moves between the wall clock and the audio clock as the context comes and goes. */
  private syncClockSource(live: AudioContext | null, duration: number): void {
    const { clock } = this;
    if (live && !clock.usingCtxClock) {
      // Smooth handoff from fallback wall clock -> Web Audio clock
      const elapsed = (perfSeconds() - clock.anchorPerfTime) * clock.rate;
      const songTime = Math.max(0, Math.min(duration, elapsed));
      this.synth.silence();
      this.followAudioClock(live, songTime);
      this.synth.seek(songTime);
    } else if (!live && clock.usingCtxClock) {
      clock.anchorToPerf(clock.pausedSongTime);
      clock.usingCtxClock = false;
    }
  }

  private wrapLoop(live: AudioContext | null, songTime: number, duration: number): void {
    const { clock } = this;
    if (!live) clock.anchorPerfTime += duration / clock.rate;
    else if (this.playsRealAudio()) this.startStems(live, songTime);
    else clock.anchorCtxTime += duration / clock.rate;
    this.synth.rewind();
    this.loopCount += 1;
  }
}
