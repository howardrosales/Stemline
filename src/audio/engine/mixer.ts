/**
 * The gain graph: one GainNode per stem plus backing, into a master and a gentle
 * compressor. Mute and focus settings are remembered before the graph exists.
 */
import { SPATIAL_STEM_ORDER, StemId } from '../../game/types';

const MASTER_GAIN = 0.78;
const ACTIVE_STEM_GAIN = 1.0; // 0 dB: foreground active highway stem
// Modern broadband music psychoacoustics (Zwicker & Fastl / ISO 532):
// -6 dB (~0.50 linear gain) pulls non-active stems & backing clearly behind the
// active instrument while keeping the full mix musical and cohesive.
const BACKGROUND_STEM_GAIN = 0.5;
// Guitar Hero style: a missed part is cut completely and comes straight back on
// the next hit. The ramps are only long enough to avoid an audible click.
const MISS_MUTE_SEC = 0.02;
const RESTORE_RAMP_SEC = 0.008;
const FOCUS_RAMP_SEC = 0.065;

type PerStem<T> = Record<StemId, T>;

const noStemGains = (): PerStem<GainNode | null> => ({
  drums: null,
  bass: null,
  guitar: null,
  piano: null,
  other: null,
});

export class StemMixer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private stemGains = noStemGains();
  private backing: GainNode | null = null;
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;

  private muted = false;
  private focusMode = false;
  private activeStem: StemId = 'drums';
  private stemMuted: PerStem<boolean> = {
    drums: false,
    bass: false,
    guitar: false,
    piano: false,
    other: false,
  };

  /** Builds the graph on a new context. */
  attach(ctx: AudioContext): void {
    this.ctx = ctx;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 12;
    compressor.ratio.value = 1.8;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.12;

    this.master = ctx.createGain();
    this.master.gain.value = this.masterLevel();
    this.master.connect(compressor);
    compressor.connect(ctx.destination);

    for (const stem of SPATIAL_STEM_ORDER) {
      const gain = ctx.createGain();
      gain.gain.value = this.targetStemGain(stem);
      gain.connect(this.master);
      this.stemGains[stem] = gain;
    }

    const backing = ctx.createGain();
    backing.gain.value = this.targetBackingGain();
    backing.connect(this.master);
    this.backing = backing;
  }

  /** Forgets the graph (its context is being closed). Settings are kept. */
  detach(): void {
    this.clearFadeTimer();
    this.ctx = null;
    this.master = null;
    this.stemGains = noStemGains();
    this.backing = null;
  }

  get output(): GainNode | null {
    return this.master;
  }

  get backingInput(): GainNode | null {
    return this.backing;
  }

  stemInput(stem: StemId): GainNode | null {
    return this.stemGains[stem];
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.ctx && this.master) {
      this.master.gain.setTargetAtTime(this.masterLevel(), this.ctx.currentTime, 0.02);
    }
  }

  setFocusMix(enabled: boolean, activeStem?: StemId): void {
    if (activeStem !== undefined) this.activeStem = activeStem;
    this.focusMode = enabled;
    if (!this.ctx) return;
    this.rampStems(FOCUS_RAMP_SEC);
    this.ramp(this.backing, this.targetBackingGain(), FOCUS_RAMP_SEC);
  }

  setActiveStem(stem: StemId): void {
    if (this.activeStem === stem) return;
    this.activeStem = stem;
    if (!this.ctx || !this.focusMode) return;
    this.rampStems(FOCUS_RAMP_SEC);
  }

  setStemMuted(stem: StemId, muted: boolean): void {
    if (this.stemMuted[stem] === muted) return;
    this.stemMuted[stem] = muted;
    const rampSec = muted ? MISS_MUTE_SEC : RESTORE_RAMP_SEC;
    this.ramp(this.stemGains[stem], this.targetStemGain(stem), rampSec);
  }

  /** Brings every missed part back. */
  resetStemGains(): void {
    for (const stem of SPATIAL_STEM_ORDER) {
      this.stemMuted[stem] = false;
      this.ramp(this.stemGains[stem], this.targetStemGain(stem), RESTORE_RAMP_SEC);
    }
    this.ramp(this.backing, this.targetBackingGain(), RESTORE_RAMP_SEC);
  }

  /** Ramps the master to silence, then calls `onSilent`. */
  fadeOut(seconds: number, onSilent: () => void): void {
    const gain = this.master?.gain;
    if (!this.ctx || !gain) return;
    this.cancelFade();
    const now = this.ctx.currentTime;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + seconds);
    this.fadeTimer = setTimeout(onSilent, seconds * 1000 + 40);
  }

  /** Puts the master volume back after (or in the middle of) a fade. */
  cancelFade(): void {
    if (this.fadeTimer === null) return;
    this.clearFadeTimer();
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(this.masterLevel(), now);
    }
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer === null) return;
    clearTimeout(this.fadeTimer);
    this.fadeTimer = null;
  }

  private masterLevel(): number {
    return this.muted ? 0 : MASTER_GAIN;
  }

  private targetStemGain(stem: StemId): number {
    if (this.stemMuted[stem]) return 0;
    const inFront = !this.focusMode || stem === this.activeStem;
    return inFront ? ACTIVE_STEM_GAIN : BACKGROUND_STEM_GAIN;
  }

  private targetBackingGain(): number {
    return this.focusMode ? BACKGROUND_STEM_GAIN : ACTIVE_STEM_GAIN;
  }

  private rampStems(rampSec: number): void {
    for (const stem of SPATIAL_STEM_ORDER) {
      this.ramp(this.stemGains[stem], this.targetStemGain(stem), rampSec);
    }
  }

  private ramp(node: GainNode | null, target: number, rampSec: number): void {
    if (!this.ctx || !node) return;
    const now = this.ctx.currentTime;
    node.gain.cancelScheduledValues(now);
    node.gain.setValueAtTime(node.gain.value, now);
    node.gain.linearRampToValueAtTime(target, now + rampSec);
  }
}
