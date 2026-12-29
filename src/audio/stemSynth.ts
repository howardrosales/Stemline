import { OutputLatencyTracker } from './outputLatency';
import { holdForForeground } from '../background/pacing';
import { DemoSongBundle, SynthEvent } from '../game/demoSongs';
import { HighwaySong, SPATIAL_STEM_ORDER, StemId } from '../game/types';

import { AudioSourceData } from './zipLoader';
import type { AnalysisJson } from '../game/charting';

export interface RealStemSongBundle {
  song: HighwaySong;
  audioBuffers: Partial<Record<StemId, AudioSourceData>>;
  backingAudio?: AudioSourceData;
  /** The separator's analysis.json, kept so the track can be shared as it arrived. */
  analysis?: AnalysisJson;
}

async function readAudioSourceBytes(src: AudioSourceData): Promise<ArrayBuffer> {
  return src instanceof ArrayBuffer ? src.slice(0) : src.arrayBuffer();
}

export type PlayableSongBundle = DemoSongBundle | RealStemSongBundle;

function isDemoBundle(bundle: PlayableSongBundle): bundle is DemoSongBundle {
  return 'synthEvents' in bundle;
}

const ACTIVE_STEM_GAIN = 1.0; // 0 dB: foreground active highway stem
// Modern broadband music psychoacoustics (Zwicker & Fastl / ISO 532):
// -6 dB (~0.50 linear gain) pulls non-active stems & backing clearly behind the
// active instrument while keeping the full mix musical and cohesive.
const BACKGROUND_STEM_GAIN = 0.50;
// Guitar Hero style: a missed part is cut completely and comes straight back on
// the next hit. The ramps are only long enough to avoid an audible click.
const MISS_MUTE_SEC = 0.02;
const RESTORE_RAMP_SEC = 0.008;
const OVERSTRUM_LEVEL = 0.22; // volume of the bad-strum clank (0 = silent)
const FOCUS_RAMP_SEC = 0.065;
const LOOKAHEAD_SEC = 0.14;

interface DecodedTrackData {
  stems: Partial<Record<StemId, AudioBuffer>>;
  backing: AudioBuffer | null;
}

// Decoded PCM is huge (~20 MB per stem-minute), so the cache is capped by size.
const LOW_MEMORY =
  typeof navigator !== 'undefined' &&
  (((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent ?? ''));
const MAX_CACHE_BYTES = (LOW_MEMORY ? 350 : 800) * 1024 * 1024;
/** Stems decoded at once; a superseded song stops at the next batch. */
const DECODE_BATCH = 2;

class DecodeSuperseded extends Error {}

function decodedBytes(data: DecodedTrackData): number {
  let total = 0;
  for (const buf of [...Object.values(data.stems), data.backing]) {
    if (buf) total += buf.length * buf.numberOfChannels * 4;
  }
  return total;
}

/**
 * Multi-stem Web Audio synthesizer with a dedicated GainNode per stem
 * so a miss cuts ONLY the missed instrument in real time.
 */
export class StemAudioEngine {
  private static trackCache = new Map<string, DecodedTrackData>();
  private static pendingDecodes = new Map<string, Promise<DecodedTrackData>>();

  /** The only song worth decoding right now: the latest one selected. */
  private static wantedId = '';
  /** Decodes run one song at a time, so fast clicking never stacks them up. */
  private static decodeQueue: Promise<unknown> = Promise.resolve();

  static evictTrack(songId: string): void {
    StemAudioEngine.trackCache.delete(songId);
    StemAudioEngine.pendingDecodes.delete(songId);
  }

  static clearCache(): void {
    StemAudioEngine.trackCache.clear();
    StemAudioEngine.pendingDecodes.clear();
  }

  private static getCached(songId: string): DecodedTrackData | undefined {
    const data = StemAudioEngine.trackCache.get(songId);
    if (data) {
      // Re-insert so eviction drops the least recently used track first.
      StemAudioEngine.trackCache.delete(songId);
      StemAudioEngine.trackCache.set(songId, data);
    }
    return data;
  }

  private static putCached(songId: string, data: DecodedTrackData): void {
    const cache = StemAudioEngine.trackCache;
    cache.set(songId, data);
    let total = 0;
    for (const entry of cache.values()) total += decodedBytes(entry);
    for (const [key, entry] of cache) {
      if (total <= MAX_CACHE_BYTES || key === songId) break;
      cache.delete(key);
      total -= decodedBytes(entry);
    }
  }

  private static async decodeTrack(ctx: AudioContext, bundle: RealStemSongBundle): Promise<DecodedTrackData> {
    const songId = bundle.song.id;
    const jobs: Array<{ stem: StemId | null; buf: AudioSourceData }> = [];
    for (const stem of SPATIAL_STEM_ORDER) {
      const buf = bundle.audioBuffers[stem];
      if (buf) jobs.push({ stem, buf });
    }
    if (bundle.backingAudio) jobs.push({ stem: null, buf: bundle.backingAudio });

    const data: DecodedTrackData = { stems: {}, backing: null };
    for (let i = 0; i < jobs.length; i += DECODE_BATCH) {
      if (StemAudioEngine.wantedId !== songId) throw new DecodeSuperseded();
      await Promise.all(
        jobs.slice(i, i + DECODE_BATCH).map(async ({ stem, buf }) => {
          const audio = await ctx.decodeAudioData(await readAudioSourceBytes(buf));
          if (stem) data.stems[stem] = audio;
          else data.backing = audio;
        })
      );
    }
    StemAudioEngine.putCached(songId, data);
    return data;
  }

  private static requestDecode(ctx: AudioContext, bundle: RealStemSongBundle): Promise<DecodedTrackData> {
    const songId = bundle.song.id;
    let pending = StemAudioEngine.pendingDecodes.get(songId);
    if (!pending) {
      const run = () => StemAudioEngine.decodeTrack(ctx, bundle);
      pending = StemAudioEngine.decodeQueue.then(run);
      const settle = () => {
        if (StemAudioEngine.pendingDecodes.get(songId) === pending) {
          StemAudioEngine.pendingDecodes.delete(songId);
        }
      };
      StemAudioEngine.decodeQueue = pending.then(settle, settle);
      StemAudioEngine.pendingDecodes.set(songId, pending);
    }
    return pending;
  }

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private stemGains: Record<StemId, GainNode | null> = {
    drums: null,
    bass: null,
    guitar: null,
    piano: null,
    other: null,
  };
  private backingGain: GainNode | null = null;
  private lastOverstrumAt = -1;
  private noiseBuffer: AudioBuffer | null = null;

  private bundle: PlayableSongBundle | null = null;
  private decodedStems: Partial<Record<StemId, AudioBuffer>> = {};
  private decodedBacking: AudioBuffer | null = null;
  private activeSources: AudioBufferSourceNode[] = [];
  private decodeToken = 0;
  private running = false;
  private muted = false;
  private anchorCtxTime = 0; // ctx.currentTime corresponding to songTime = 0 of current loop
  private anchorPerfTime = 0; // performance.now()/1000 fallback when AudioContext is suspended
  private usingCtxClock = false;
  private pausedSongTime = 0;
  private nextEventIdx = 0;
  private sortedEvents: SynthEvent[] = [];
  private loopCount = 0;
  private latency = new OutputLatencyTracker();
  /** Song seconds per real second. Below 1 only in practice drills. */
  private rate = 1;
  private focusMode = false;
  private activeStem: StemId = 'drums';
  private stemMuted: Record<StemId, boolean> = {
    drums: false,
    bass: false,
    guitar: false,
    piano: false,
    other: false,
  };

  private getTargetStemGain(stem: StemId): number {
    if (this.stemMuted[stem]) return 0;
    return !this.focusMode || stem === this.activeStem ? ACTIVE_STEM_GAIN : BACKGROUND_STEM_GAIN;
  }

  private getTargetBackingGain(): number {
    return this.focusMode ? BACKGROUND_STEM_GAIN : ACTIVE_STEM_GAIN;
  }

  private rampNode(node: GainNode | null, target: number, rampSec: number): void {
    if (!this.ctx || !node) return;
    const now = this.ctx.currentTime;
    node.gain.cancelScheduledValues(now);
    node.gain.setValueAtTime(node.gain.value, now);
    node.gain.linearRampToValueAtTime(target, now + rampSec);
  }

  ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();

      const compressor = this.ctx.createDynamicsCompressor();
      compressor.threshold.value = -6;
      compressor.knee.value = 12;
      compressor.ratio.value = 1.8;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.12;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.78;
      this.masterGain.connect(compressor);
      compressor.connect(this.ctx.destination);

      for (const stem of SPATIAL_STEM_ORDER) {
        const g = this.ctx.createGain();
        g.gain.value = this.getTargetStemGain(stem);
        g.connect(this.masterGain);
        this.stemGains[stem] = g;
      }

      const bg = this.ctx.createGain();
      bg.gain.value = this.getTargetBackingGain();
      bg.connect(this.masterGain);
      this.backingGain = bg;

      // Reusable short noise buffer for snare/hat/clap
      const length = Math.floor(this.ctx.sampleRate * 0.25);
      const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buffer;
    }

    // Not just 'suspended': iOS reports 'interrupted' after a call or Siri.
    if (this.ctx.state !== 'running') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlockFromGesture(): void {
    if (this.ctx && this.ctx.state !== 'running') {
      if (this.running && !this.usingCtxClock) {
        this.anchorPerfTime = performance.now() / 1000 - this.pausedSongTime / this.rate;
      }
      void this.ctx.resume().catch(() => {});
    } else if (!this.ctx) {
      this.ensureContext();
    }
  }

  isBundleReady(bundle: PlayableSongBundle): boolean {
    if (isDemoBundle(bundle)) return true;
    if (StemAudioEngine.trackCache.has(bundle.song.id)) return true;
    if (this.bundle?.song.id === bundle.song.id && this.hasDecodedAudio()) return true;
    return false;
  }

  load(bundle: PlayableSongBundle): void {
    this.stopBufferSources();
    this.cancelFade();
    this.decodeToken += 1;
    const sameSong = this.bundle?.song.id === bundle.song.id;
    this.bundle = bundle;
    StemAudioEngine.wantedId = bundle.song.id;
    const cached = StemAudioEngine.getCached(bundle.song.id);
    if (cached) {
      this.decodedStems = cached.stems;
      this.decodedBacking = cached.backing;
    } else if (!sameSong) {
      this.decodedStems = {};
      this.decodedBacking = null;
    }
    this.sortedEvents = isDemoBundle(bundle)
      ? [...bundle.synthEvents].sort((a, b) => a.time - b.time)
      : [];
    this.rate = 1;
    this.pausedSongTime = 0;
    this.nextEventIdx = 0;
    this.loopCount = 0;
    this.usingCtxClock = false;
    this.anchorPerfTime = performance.now() / 1000;
    if (this.ctx) {
      this.anchorCtxTime = this.ctx.currentTime;
    }
    this.resetStemGains();
  }

  /**
   * Decodes raw audio ArrayBuffers (.mp3 / .flac / .wav) for real stems + optional vocals backing track.
   * One song decodes at a time and a superseded one is abandoned, so rapid switching across tracks
   * stays responsive; repeat requests share the in-flight promise or the cache.
   */
  async decodeRealStems(bundle: RealStemSongBundle): Promise<void> {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const myToken = this.decodeToken;
    const songId = bundle.song.id;

    StemAudioEngine.wantedId = songId;
    let res = StemAudioEngine.getCached(songId);
    // The player is waiting for this one: background imports hold their next step.
    const release = holdForForeground();
    try {
      while (!res) {
        try {
          res = await StemAudioEngine.requestDecode(ctx, bundle);
        } catch (err) {
          if (!(err instanceof DecodeSuperseded)) throw err;
          // Another song was picked. Retry only if this one was picked again meanwhile.
          if (StemAudioEngine.wantedId !== songId) return;
        }
      }
    } finally {
      release();
    }

    if (myToken !== this.decodeToken) return;
    this.decodedStems = res.stems;
    this.decodedBacking = res.backing;

    if (this.running && ctx.state === 'running') {
      const songTime = Math.max(0, Math.min(bundle.song.duration, this.pausedSongTime));
      this.startBufferSources(ctx, songTime);
    }
  }

  private hasDecodedAudio(): boolean {
    return Boolean(this.decodedBacking) || Object.keys(this.decodedStems).length > 0;
  }

  private stopBufferSources(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
      src.disconnect();
    }
    this.activeSources = [];
  }

  private startBufferSources(ctx: AudioContext, fromSongTime: number): void {
    this.stopBufferSources();
    const startAt = ctx.currentTime + 0.015;
    this.anchorCtxTime = startAt - fromSongTime / this.rate;

    for (const stem of SPATIAL_STEM_ORDER) {
      const buffer = this.decodedStems[stem];
      const dest = this.stemGains[stem];
      if (!buffer || !dest) continue;
      if (fromSongTime >= buffer.duration) continue;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = this.rate;
      src.connect(dest);
      src.start(startAt, Math.max(0, fromSongTime));
      this.activeSources.push(src);
    }

    if (this.decodedBacking && this.backingGain && fromSongTime < this.decodedBacking.duration) {
      const vSrc = ctx.createBufferSource();
      vSrc.buffer = this.decodedBacking;
      vSrc.playbackRate.value = this.rate;
      vSrc.connect(this.backingGain);
      vSrc.start(startAt, Math.max(0, fromSongTime));
      this.activeSources.push(vSrc);
    }
  }

  private fadeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Lets the last of the song ring away, then stops. For ending before the file does. */
  fadeOut(seconds: number): void {
    const gain = this.masterGain?.gain;
    if (!this.ctx || !gain || !this.running || !this.usingCtxClock) {
      this.pause();
      return;
    }
    this.cancelFade();
    const now = this.ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + seconds);
    this.fadeTimer = setTimeout(() => this.pause(), seconds * 1000 + 40);
  }

  /** Puts the master volume back after (or in the middle of) a fade. */
  private cancelFade(): void {
    if (this.fadeTimer === null) return;
    clearTimeout(this.fadeTimer);
    this.fadeTimer = null;
    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 0.78, now);
    }
  }

  /**
   * Tape-style speed: real stems drop in pitch when slowed, synth demos only
   * slow down. load() puts it back to 1.
   */
  setRate(rate: number): void {
    const next = Math.max(0.5, Math.min(1, rate));
    if (next === this.rate) return;
    const wasRunning = this.running;
    this.pause();
    this.rate = next;
    if (wasRunning) this.start();
  }

  start(fromSongTime = this.pausedSongTime): void {
    this.cancelFade();
    const ctx = this.ensureContext();
    if (!this.bundle) return;
    this.running = true;
    this.pausedSongTime = fromSongTime;
    this.nextEventIdx = this.sortedEvents.findIndex((e) => e.time >= fromSongTime);
    if (this.nextEventIdx === -1) this.nextEventIdx = this.sortedEvents.length;
    this.anchorPerfTime = performance.now() / 1000 - fromSongTime / this.rate;
    if (ctx && ctx.state === 'running') {
      if (!isDemoBundle(this.bundle) && this.hasDecodedAudio()) {
        this.startBufferSources(ctx, fromSongTime);
      } else {
        this.anchorCtxTime = ctx.currentTime - fromSongTime / this.rate;
      }
      this.usingCtxClock = true;
    } else {
      this.usingCtxClock = false;
    }
  }

  pause(): void {
    if (!this.running) return;
    this.stopBufferSources();
    this.cancelFade();
    if (this.bundle) {
      const elapsed = this.getSongTime();
      this.pausedSongTime = Math.max(0, Math.min(this.bundle.song.duration, elapsed));
    }
    this.running = false;
  }

  restart(): void {
    this.stopBufferSources();
    this.cancelFade();
    this.pausedSongTime = 0;
    this.loopCount = 0;
    this.nextEventIdx = 0;
    this.resetStemGains();
    this.anchorPerfTime = performance.now() / 1000;
    if (this.ctx) {
      this.anchorCtxTime = this.ctx.currentTime;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.78, this.ctx.currentTime, 0.02);
    }
  }

  setFocusMix(enabled: boolean, activeStem?: StemId): void {
    if (activeStem !== undefined) {
      this.activeStem = activeStem;
    }
    this.focusMode = enabled;
    if (!this.ctx) return;
    for (const stem of SPATIAL_STEM_ORDER) {
      this.rampNode(this.stemGains[stem], this.getTargetStemGain(stem), FOCUS_RAMP_SEC);
    }
    this.rampNode(this.backingGain, this.getTargetBackingGain(), FOCUS_RAMP_SEC);
  }

  setActiveStem(stem: StemId): void {
    if (this.activeStem === stem) return;
    this.activeStem = stem;
    if (!this.ctx || !this.focusMode) return;
    for (const s of SPATIAL_STEM_ORDER) {
      this.rampNode(this.stemGains[s], this.getTargetStemGain(s), FOCUS_RAMP_SEC);
    }
  }

  setStemMuted(stem: StemId, muted: boolean): void {
    if (this.stemMuted[stem] === muted) return;
    this.stemMuted[stem] = muted;
    this.rampNode(this.stemGains[stem], this.getTargetStemGain(stem), muted ? MISS_MUTE_SEC : RESTORE_RAMP_SEC);
  }

  resetStemGains(): void {
    for (const stem of SPATIAL_STEM_ORDER) {
      this.stemMuted[stem] = false;
      this.rampNode(this.stemGains[stem], this.getTargetStemGain(stem), RESTORE_RAMP_SEC);
    }
    this.rampNode(this.backingGain, this.getTargetBackingGain(), RESTORE_RAMP_SEC);
  }

  /**
   * Bad-strum "clank": a short, choked string scrape. Played only for a wrong
   * tap; a note that simply goes by is silent, as in Guitar Hero.
   */
  playOverstrum(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running' || !this.masterGain || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    if (now - this.lastOverstrumAt < 0.09) return; // two thumbs = one clank
    this.lastOverstrumAt = now;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(OVERSTRUM_LEVEL, now + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    env.connect(this.masterGain);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 900;
    filter.Q.value = 0.9;
    filter.connect(env);

    const scrape = ctx.createBufferSource();
    scrape.buffer = this.noiseBuffer;
    scrape.connect(filter);

    // Two clashing low notes give the sour, muted-string character.
    const sources: AudioScheduledSourceNode[] = [scrape];
    for (const hz of [98, 139]) {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(hz, now);
      osc.frequency.exponentialRampToValueAtTime(hz * 0.85, now + 0.1);
      osc.connect(filter);
      sources.push(osc);
    }
    for (const source of sources) {
      source.start(now);
      source.stop(now + 0.12);
    }
  }

  /**
   * How far the song position reads ahead of what is being heard, in song
   * seconds. 0 while the audio clock is not driving.
   */
  getOutputLagSec(): number {
    if (!this.running || !this.usingCtxClock || !this.ctx) return 0;
    return this.latency.read(this.ctx, performance.now()) * this.rate;
  }

  /** The same figure in real milliseconds, for the settings panel. */
  getOutputLatencyMs(): number {
    return this.ctx ? Math.round(this.latency.read(this.ctx, performance.now()) * 1000) : 0;
  }

  /** Live song position for judging a tap (no side effects, unlike tick()). */
  getSongTime(): number {
    if (!this.running) return this.pausedSongTime;
    const real =
      this.usingCtxClock && this.ctx
        ? this.ctx.currentTime - this.anchorCtxTime
        : performance.now() / 1000 - this.anchorPerfTime;
    return real * this.rate;
  }

  /**
   * Returns current songTime and whether a seamless loop wrapped this tick.
   * Uses Web Audio clock when running, with seamless monotonic fallback when suspended.
   */
  tick(): { songTime: number; wrapped: boolean; loopCount: number } {
    if (!this.bundle) {
      return { songTime: 0, wrapped: false, loopCount: 0 };
    }
    if (!this.running) {
      return { songTime: this.pausedSongTime, wrapped: false, loopCount: this.loopCount };
    }

    const duration = this.bundle.song.duration;
    const perfNow = performance.now() / 1000;
    const audioReady = Boolean(this.ctx && this.ctx.state === 'running');

    if (audioReady && !this.usingCtxClock && this.ctx) {
      // Smooth handoff from fallback wall clock -> Web Audio clock
      const currentSongTime = Math.max(0, Math.min(duration, (perfNow - this.anchorPerfTime) * this.rate));
      if (!isDemoBundle(this.bundle) && this.hasDecodedAudio()) {
        this.startBufferSources(this.ctx, currentSongTime);
      } else {
        this.anchorCtxTime = this.ctx.currentTime - currentSongTime / this.rate;
      }
      this.usingCtxClock = true;
      this.nextEventIdx = this.sortedEvents.findIndex((e) => e.time >= currentSongTime);
      if (this.nextEventIdx === -1) this.nextEventIdx = this.sortedEvents.length;
    } else if (!audioReady && this.usingCtxClock) {
      const currentSongTime = this.pausedSongTime;
      this.anchorPerfTime = perfNow - currentSongTime / this.rate;
      this.usingCtxClock = false;
    }

    let songTime =
      audioReady && this.ctx
        ? Math.max(0, this.ctx.currentTime - this.anchorCtxTime) * this.rate
        : (perfNow - this.anchorPerfTime) * this.rate;

    let wrapped = false;
    if (songTime >= duration) {
      songTime = songTime % duration;
      if (audioReady && this.ctx) {
        if (!isDemoBundle(this.bundle) && this.hasDecodedAudio()) {
          this.startBufferSources(this.ctx, songTime);
        } else {
          this.anchorCtxTime += duration / this.rate;
        }
      } else {
        this.anchorPerfTime += duration / this.rate;
      }
      this.nextEventIdx = 0;
      this.loopCount += 1;
      wrapped = true;
    }

    // Lookahead scheduler runs only for synth demo songs when AudioContext is unlocked
    if (audioReady && this.ctx && isDemoBundle(this.bundle)) {
      const horizon = songTime + LOOKAHEAD_SEC * this.rate;
      while (
        this.nextEventIdx < this.sortedEvents.length &&
        this.sortedEvents[this.nextEventIdx].time <= horizon
      ) {
        const ev = this.sortedEvents[this.nextEventIdx];
        const when = this.anchorCtxTime + ev.time / this.rate;
        if (when >= this.ctx.currentTime - 0.04) {
          this.scheduleEvent(
            this.rate === 1 ? ev : { ...ev, duration: ev.duration / this.rate },
            Math.max(this.ctx.currentTime, when)
          );
        }
        this.nextEventIdx += 1;
      }
    }

    this.pausedSongTime = songTime;
    return { songTime, wrapped, loopCount: this.loopCount };
  }

  private scheduleEvent(ev: SynthEvent, when: number): void {
    const ctx = this.ctx;
    const dest = this.stemGains[ev.stem];
    if (!ctx || !dest) return;

    if (ev.stem === 'drums') {
      this.scheduleDrum(ctx, dest, ev, when);
    } else if (ev.stem === 'bass' && ev.freq) {
      this.scheduleBass(ctx, dest, ev.freq, when, ev.duration, ev.gain);
    } else if (ev.stem === 'guitar' && ev.freq) {
      this.scheduleGuitar(ctx, dest, ev.freq, when, ev.duration, ev.gain);
    } else if (ev.stem === 'piano' && ev.freq) {
      this.schedulePiano(ctx, dest, ev.freq, when, ev.duration, ev.gain);
    } else if (ev.stem === 'other' && ev.freq) {
      this.schedulePad(ctx, dest, ev.freq, when, ev.duration, ev.gain);
    }
  }

  private scheduleDrum(ctx: AudioContext, dest: AudioNode, ev: SynthEvent, when: number): void {
    if (ev.drumKind === 'kick') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, when);
      osc.frequency.exponentialRampToValueAtTime(42, when + 0.12);
      gain.gain.setValueAtTime(ev.gain * 0.65, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.22);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(when);
      osc.stop(when + 0.24);
      return;
    }

    if (ev.drumKind === 'tom') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(195, when);
      osc.frequency.exponentialRampToValueAtTime(88, when + 0.15);
      gain.gain.setValueAtTime(ev.gain * 0.5, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.2);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(when);
      osc.stop(when + 0.22);
      return;
    }

    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    if (ev.drumKind === 'snare' || ev.drumKind === 'clap') {
      filter.type = 'bandpass';
      filter.frequency.value = ev.drumKind === 'clap' ? 1650 : 1200;
      filter.Q.value = 0.85;
      gain.gain.setValueAtTime(ev.gain * 0.42, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + (ev.drumKind === 'clap' ? 0.11 : 0.16));
      src.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      src.start(when);
      src.stop(when + 0.18);
    } else {
      // hat
      filter.type = 'highpass';
      filter.frequency.value = 6500;
      gain.gain.setValueAtTime(ev.gain * 0.24, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.055);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(dest);
      src.start(when);
      src.stop(when + 0.07);
    }
  }

  private scheduleBass(ctx: AudioContext, dest: AudioNode, freq: number, when: number, dur: number, level: number): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, when);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520, when);
    filter.frequency.exponentialRampToValueAtTime(190, when + Math.max(0.15, dur));
    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(level * 0.42, when + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, when + Math.max(0.16, dur + 0.05));
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + dur + 0.08);
  }

  private scheduleGuitar(ctx: AudioContext, dest: AudioNode, freq: number, when: number, dur: number, level: number): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, when);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, when);
    filter.frequency.exponentialRampToValueAtTime(750, when + Math.max(0.18, dur));
    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(level * 0.45, when + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, when + Math.max(0.22, dur + 0.08));
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + dur + 0.12);
  }

  private schedulePiano(ctx: AudioContext, dest: AudioNode, freq: number, when: number, dur: number, level: number): void {
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    overtone.type = 'triangle';
    osc.frequency.setValueAtTime(freq, when);
    overtone.frequency.setValueAtTime(freq * 2, when);

    const oGain = ctx.createGain();
    oGain.gain.value = 0.18;

    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(level * 0.42, when + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, when + Math.max(0.24, dur + 0.14));

    osc.connect(gain);
    overtone.connect(oGain);
    oGain.connect(gain);
    gain.connect(dest);

    osc.start(when);
    overtone.start(when);
    const stopAt = when + dur + 0.18;
    osc.stop(stopAt);
    overtone.stop(stopAt);
  }

  private schedulePad(ctx: AudioContext, dest: AudioNode, freq: number, when: number, dur: number, level: number): void {
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq, when);
    filter.type = 'lowpass';
    filter.frequency.value = 640;
    gain.gain.setValueAtTime(0.001, when);
    gain.gain.linearRampToValueAtTime(level * 0.25, when + 0.09);
    gain.gain.setValueAtTime(level * 0.22, when + Math.max(0.12, dur - 0.15));
    gain.gain.exponentialRampToValueAtTime(0.001, when + dur + 0.2);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    osc.start(when);
    osc.stop(when + dur + 0.24);
  }

  dispose(): void {
    this.running = false;
    this.stopBufferSources();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
