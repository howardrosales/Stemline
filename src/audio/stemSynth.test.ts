import test from 'node:test';
import assert from 'node:assert/strict';
import { StemAudioEngine } from './stemSynth';
import type { PlayableSongBundle, RealStemSongBundle } from '../model/bundle';

// Just enough Web Audio to see which notes would still be heard.
interface Voice {
  startAt: number;
  stopAt: number;
}
let voices: Voice[] = [];
let ctx: FakeContext;

const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
  setTargetAtTime() {},
  cancelScheduledValues() {},
});

const node = () => ({
  gain: param(),
  frequency: param(),
  Q: param(),
  playbackRate: param(),
  threshold: param(),
  knee: param(),
  ratio: param(),
  attack: param(),
  release: param(),
  connect() {},
  disconnect() {},
});

const source = () => {
  const voice = { startAt: 0, stopAt: Infinity };
  return {
    ...node(),
    start(when: number) {
      voice.startAt = when;
      voices.push(voice);
    },
    stop(when = ctx.currentTime) {
      voice.stopAt = when;
    },
  };
};

class FakeContext {
  currentTime = 0;
  state = 'running';
  sampleRate = 100;
  destination = {};
  constructor() {
    ctx = this;
  }
  createGain = node;
  createBiquadFilter = node;
  createDynamicsCompressor = node;
  createOscillator = source;
  createBufferSource = source;
  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }
  async decodeAudioData() {
    return { duration: 10, length: 100, numberOfChannels: 2 };
  }
  async resume() {}
  async close() {}
}

const demo = {
  song: { id: 'demo', duration: 10 },
  synthEvents: [
    { stem: 'backing', time: 0, duration: 3, freq: 220, gain: 0.5 },
    { stem: 'bass', time: 1.1, duration: 0.3, freq: 110, gain: 0.5 },
  ],
} as unknown as PlayableSongBundle;

const audible = () => voices.filter((v) => v.stopAt > Math.max(ctx.currentTime, v.startAt)).length;

function withEngine(run: (engine: StemAudioEngine) => void | Promise<void>) {
  return async () => {
    const globals = globalThis as { window?: unknown };
    const previous = globals.window;
    globals.window = { AudioContext: FakeContext };
    voices = [];
    const engine = new StemAudioEngine();
    try {
      await run(engine);
    } finally {
      engine.dispose();
      globals.window = previous;
    }
  };
}

const playDemo = (engine: StemAudioEngine, from = 0) => {
  engine.load(demo);
  engine.start(from);
  engine.tick();
};

test(
  'pausing cuts the notes of a demo song',
  withEngine((engine) => {
    playDemo(engine);
    ctx.currentTime = 0.5;
    assert.equal(audible(), 1);
    engine.pause();
    assert.equal(audible(), 0);
  })
);

test(
  'switching songs cuts the notes of the old one',
  withEngine((engine) => {
    playDemo(engine);
    ctx.currentTime = 0.5;
    engine.load({ song: { id: 'next', duration: 5 }, synthEvents: [] } as never);
    assert.equal(audible(), 0);
  })
);

test(
  'a note already queued is not doubled by pause and resume',
  withEngine((engine) => {
    playDemo(engine, 1);
    engine.pause();
    ctx.currentTime = 0.02;
    engine.start();
    engine.tick();
    assert.equal(audible(), 1);
  })
);

test(
  'restart leaves the engine stopped at 0:00',
  withEngine((engine) => {
    playDemo(engine);
    engine.restart();
    ctx.currentTime = 2;
    assert.equal(engine.getSongTime(), 0);
  })
);

test(
  'a track removed while decoding is not cached again',
  withEngine(async (engine) => {
    const real = {
      song: { id: 'removed', duration: 10 },
      audioBuffers: { drums: new ArrayBuffer(1) },
    } as unknown as RealStemSongBundle;
    engine.load(real);
    const decoding = engine.decodeRealStems(real);
    StemAudioEngine.evictTrack('removed');
    await decoding;
    assert.equal(new StemAudioEngine().isBundleReady(real), false);
  })
);
