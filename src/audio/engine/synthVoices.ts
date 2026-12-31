/**
 * The demo songs' synthesised instruments. Each note returns the sources it
 * started, so the caller can silence them early.
 */
import type { SynthEvent } from '../../model/bundle';

export type Voice = AudioScheduledSourceNode[];

/** Reusable short noise buffer for snare/hat/clap and the overstrum scrape. */
export function createNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * 0.25);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** A struck drum: one oscillator dropping in pitch. */
interface PitchedDrum {
  wave: OscillatorType;
  fromHz: number;
  toHz: number;
  sweepSec: number;
  level: number;
  decaySec: number;
  stopSec: number;
}

/** A noise drum: a filtered burst of the noise buffer. */
interface NoiseDrum {
  filter: BiquadFilterType;
  hz: number;
  q?: number;
  level: number;
  decaySec: number;
  stopSec: number;
}

/** A plucked string: one oscillator through a closing low-pass. */
interface Pluck {
  wave: OscillatorType;
  openHz: number;
  closedHz: number;
  minSweepSec: number;
  level: number;
  attackSec: number;
  minDecaySec: number;
  releaseSec: number;
  tailSec: number;
}

const KICK: PitchedDrum = {
  wave: 'sine',
  fromHz: 145,
  toHz: 42,
  sweepSec: 0.12,
  level: 0.65,
  decaySec: 0.22,
  stopSec: 0.24,
};
const TOM: PitchedDrum = {
  wave: 'triangle',
  fromHz: 195,
  toHz: 88,
  sweepSec: 0.15,
  level: 0.5,
  decaySec: 0.2,
  stopSec: 0.22,
};

const SNARE: NoiseDrum = {
  filter: 'bandpass',
  hz: 1200,
  q: 0.85,
  level: 0.42,
  decaySec: 0.16,
  stopSec: 0.18,
};
const CLAP: NoiseDrum = { ...SNARE, hz: 1650, decaySec: 0.11 };
const HAT: NoiseDrum = {
  filter: 'highpass',
  hz: 6500,
  level: 0.24,
  decaySec: 0.055,
  stopSec: 0.07,
};

const BASS: Pluck = {
  wave: 'sawtooth',
  openHz: 520,
  closedHz: 190,
  minSweepSec: 0.15,
  level: 0.42,
  attackSec: 0.012,
  minDecaySec: 0.16,
  releaseSec: 0.05,
  tailSec: 0.08,
};
const GUITAR: Pluck = {
  wave: 'triangle',
  openHz: 2200,
  closedHz: 750,
  minSweepSec: 0.18,
  level: 0.45,
  attackSec: 0.008,
  minDecaySec: 0.22,
  releaseSec: 0.08,
  tailSec: 0.12,
};

function pitchedDrum(
  ctx: AudioContext,
  dest: AudioNode,
  drum: PitchedDrum,
  level: number,
  when: number
): Voice {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = drum.wave;
  osc.frequency.setValueAtTime(drum.fromHz, when);
  osc.frequency.exponentialRampToValueAtTime(drum.toHz, when + drum.sweepSec);
  gain.gain.setValueAtTime(level * drum.level, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + drum.decaySec);
  osc.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + drum.stopSec);
  return [osc];
}

function noiseDrum(
  ctx: AudioContext,
  dest: AudioNode,
  noise: AudioBuffer,
  drum: NoiseDrum,
  level: number,
  when: number
): Voice {
  const source = ctx.createBufferSource();
  source.buffer = noise;
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  filter.type = drum.filter;
  filter.frequency.value = drum.hz;
  if (drum.q !== undefined) filter.Q.value = drum.q;
  gain.gain.setValueAtTime(level * drum.level, when);
  gain.gain.exponentialRampToValueAtTime(0.001, when + drum.decaySec);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  source.start(when);
  source.stop(when + drum.stopSec);
  return [source];
}

function drumHit(
  ctx: AudioContext,
  dest: AudioNode,
  noise: AudioBuffer | null,
  ev: SynthEvent,
  when: number
): Voice {
  if (ev.drumKind === 'kick') return pitchedDrum(ctx, dest, KICK, ev.gain, when);
  if (ev.drumKind === 'tom') return pitchedDrum(ctx, dest, TOM, ev.gain, when);
  if (!noise) return [];
  const drum = ev.drumKind === 'snare' ? SNARE : ev.drumKind === 'clap' ? CLAP : HAT;
  return noiseDrum(ctx, dest, noise, drum, ev.gain, when);
}

function pluck(
  ctx: AudioContext,
  dest: AudioNode,
  string: Pluck,
  freq: number,
  when: number,
  dur: number,
  level: number
): Voice {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = string.wave;
  osc.frequency.setValueAtTime(freq, when);
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(string.openHz, when);
  filter.frequency.exponentialRampToValueAtTime(
    string.closedHz,
    when + Math.max(string.minSweepSec, dur)
  );
  gain.gain.setValueAtTime(0.001, when);
  gain.gain.linearRampToValueAtTime(level * string.level, when + string.attackSec);
  gain.gain.exponentialRampToValueAtTime(
    0.001,
    when + Math.max(string.minDecaySec, dur + string.releaseSec)
  );
  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(when);
  osc.stop(when + dur + string.tailSec);
  return [osc];
}

function pianoKey(
  ctx: AudioContext,
  dest: AudioNode,
  freq: number,
  when: number,
  dur: number,
  level: number
): Voice {
  const osc = ctx.createOscillator();
  const overtone = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  overtone.type = 'triangle';
  osc.frequency.setValueAtTime(freq, when);
  overtone.frequency.setValueAtTime(freq * 2, when);

  const overtoneGain = ctx.createGain();
  overtoneGain.gain.value = 0.18;

  gain.gain.setValueAtTime(0.001, when);
  gain.gain.linearRampToValueAtTime(level * 0.42, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.001, when + Math.max(0.24, dur + 0.14));

  osc.connect(gain);
  overtone.connect(overtoneGain);
  overtoneGain.connect(gain);
  gain.connect(dest);

  osc.start(when);
  overtone.start(when);
  const stopAt = when + dur + 0.18;
  osc.stop(stopAt);
  overtone.stop(stopAt);
  return [osc, overtone];
}

function padNote(
  ctx: AudioContext,
  dest: AudioNode,
  freq: number,
  when: number,
  dur: number,
  level: number
): Voice {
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
  return [osc];
}

/** Schedules one note of a demo song at context time `when`. */
export function playSynthEvent(
  ctx: AudioContext,
  dest: AudioNode,
  noise: AudioBuffer | null,
  ev: SynthEvent,
  when: number
): Voice {
  if (ev.stem === 'drums') return drumHit(ctx, dest, noise, ev, when);

  const { freq, duration, gain } = ev;
  if (!freq) return [];
  switch (ev.stem) {
    case 'bass':
      return pluck(ctx, dest, BASS, freq, when, duration, gain);
    case 'guitar':
      return pluck(ctx, dest, GUITAR, freq, when, duration, gain);
    case 'piano':
      return pianoKey(ctx, dest, freq, when, duration, gain);
    case 'backing':
      return padNote(ctx, dest, freq, when, duration, gain);
  }
}
