import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../game/engine';
import type { ChartNote, HighwaySong } from '../game/types';
import type { PlayableSongBundle } from '../model/bundle';
import { GameSession, SessionAudio, SessionChange, SessionHost } from './gameSession';

function chart(notes: Partial<ChartNote>[], duration = 30): HighwaySong {
  return {
    id: 'session',
    title: 'Session',
    bpm: 120,
    duration,
    beats: [],
    downbeats: Array.from({ length: duration / 2 + 1 }, (_, i) => i * 2),
    sections: [{ start: 0, end: duration, label: 'verse' }],
    stems: {
      drums: [],
      bass: [],
      guitar: notes.map((n, i) => ({
        id: `n${i}`,
        stem: 'guitar',
        spotTime: 1,
        lane: 1,
        type: 'tap',
        length: 0,
        ...n,
      })) as ChartNote[],
      piano: [],
    },
  };
}

/** A first note already on the road at 0:00, so a run starts with a 3-2-1. */
const SOON = chart([{ type: 'hold', length: 6 }]);
/** Nothing to see for a long while, so a run starts at once. */
const LATE = chart([{ spotTime: 20 }]);

function setup(song = SOON) {
  const calls: string[] = [];
  const changes: SessionChange[] = [];
  const scored: string[] = [];
  const clock = { songTime: 0, wrapped: false };
  const host = { hidden: false, ready: true };

  const log =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(args.length ? `${name}:${args.join(',')}` : name);
    };
  const audio: SessionAudio = {
    load: log('load'),
    isBundleReady: () => host.ready,
    decodeRealStems: async () => {},
    ensureContext: () => null,
    unlockFromGesture: () => {},
    start: log('start'),
    pause: log('pause'),
    restart: log('restart'),
    fadeOut: log('fadeOut'),
    setRate: log('rate'),
    tick: () => ({ ...clock, loopCount: 0 }),
    getSongTime: () => clock.songTime,
    getOutputLagSec: () => 0,
    getOutputLatencyMs: () => 0,
    setMuted: log('muted'),
    setFocusMix: log('focus'),
    setActiveStem: log('activeStem'),
    setStemMuted: () => {},
    playOverstrum: log('overstrum'),
  };
  const sessionHost: SessionHost = {
    scrollSpeedFor: () => 1,
    speedAt: (s) => s.scrollSpeed,
    geometry: () => undefined,
    inputOffsetMs: () => 0,
    latencySync: () => false,
    isHidden: () => host.hidden,
    startScoring: () => scored.push('start'),
    dropScoring: () => scored.push('drop'),
    dealScene: () => {},
    showEvents: () => {},
    showStems: () => {},
    songAhead: () => {},
    judgeRun: () => {
      scored.push('judge');
      return { result: null, best: null };
    },
    drillCleared: () => scored.push('drillCleared'),
  };

  const bundle: PlayableSongBundle = { song, synthEvents: [] };
  const session = new GameSession(createInitialState(song, 1));
  session.connect(sessionHost);
  session.attachAudio(audio, bundle);
  session.subscribe((c) => changes.push(c));
  calls.length = 0;

  /** Runs frames with the audio clock at `songTime`. */
  const playTo = (songTime: number) => {
    while (session.countdown > 0 || session.state.songTime < 0) session.step(0.5);
    clock.songTime = songTime;
    session.step(0.016);
  };

  return { session, bundle, calls, changes, scored, clock, host, playTo };
}

/** Nothing belonging to a run may still be set. */
function assertNoRunLeft(session: GameSession) {
  assert.equal(session.countdown, 0);
  assert.equal(session.view.countdown, null);
  assert.equal(session.view.drill, null);
  assert.equal(session.drill, null);
  assert.equal(session.view.runResult, null);
  assert.equal(session.view.summaryBest, null);
  assert.equal(session.view.finale, false);
  assert.equal(session.view.settingsOpen, false);
  assert.ok(session.state.pressedLanes.every((p) => !p));
}

test('launch counts in, then starts the audio', async () => {
  const { session, bundle, calls, changes } = setup();
  await session.launch(bundle);

  assert.equal(session.view.phase, 'playing');
  assert.equal(session.view.countdown, 3);
  assert.ok(!calls.includes('start:0'));
  assert.equal(changes.at(-1), 'launch');

  changes.length = 0;
  for (let i = 0; i < 200; i++) session.step(0.02);
  assert.equal(session.view.countdown, null);
  // 2, 1 and gone: frames that show the same numeral are not published.
  assert.equal(changes.length, 3);
});

test('launch with an open road starts the audio at once', async () => {
  const { session, bundle, calls } = setup(LATE);
  await session.launch(bundle);
  assert.equal(session.view.countdown, null);
  assert.ok(calls.includes('start:0'));
});

test('pause drops the countdown and held fingers; resume counts back in', async () => {
  const { session, bundle, changes } = setup();
  await session.launch(bundle);
  session.pointerDown(1, 1, 0);
  assert.equal(session.state.pressedLanes[1], true);

  session.pause();
  assert.equal(session.view.phase, 'paused');
  assert.equal(session.countdown, 0);
  assert.equal(session.view.countdown, null);
  assert.equal(session.state.pressedLanes[1], false);

  session.resume();
  assert.equal(session.view.phase, 'playing');
  assert.equal(session.view.countdown, 3);
  assert.deepEqual(changes.slice(-2), ['pause', 'resume']);
  // The pointer was forgotten, so lifting it now releases nothing.
  session.laneDown(1, 0);
  session.pointerUp(1, 0);
  assert.equal(session.state.pressedLanes[1], true);
});

for (const transition of ['restart', 'toMenu'] as const) {
  test(`${transition} leaves no countdown or held lane behind`, async () => {
    const { session, bundle } = setup();
    await session.launch(bundle);
    session.pointerDown(1, 1, 0);
    session.openSettings();

    if (transition === 'restart') session.restart();
    else session.toMenu(bundle);

    assert.equal(session.view.settingsOpen, false);
    assert.ok(session.state.pressedLanes.every((p) => !p));
    if (transition === 'restart') {
      assert.equal(session.view.countdown, 3);
    } else {
      assert.equal(session.view.phase, 'title');
      assertNoRunLeft(session);
    }
    // Settings forgot that it had interrupted a run.
    session.closeSettings();
    assert.equal(session.view.phase, transition === 'restart' ? 'playing' : 'title');
  });
}

test('settings pauses a run and gives it back; dismissing does not', async () => {
  const { session, bundle } = setup();
  await session.launch(bundle);

  session.openSettings();
  assert.equal(session.view.phase, 'paused');
  session.closeSettings();
  assert.equal(session.view.phase, 'playing');

  session.openSettings();
  session.dismissSettings();
  assert.equal(session.view.phase, 'paused');
});

test('end scores the run once, when the audio clock reaches the finish', async () => {
  const { session, bundle, scored, changes, playTo } = setup(chart([{ spotTime: 1 }]));
  await session.launch(bundle);
  playTo(30);

  assert.equal(session.view.phase, 'ended');
  assert.equal(session.view.finale, true);
  assert.equal(changes.at(-1), 'end');
  session.end(30);
  assert.equal(scored.filter((s) => s === 'judge').length, 1);

  session.toMenu(bundle);
  assertNoRunLeft(session);
});

test('ending before the file does lets the tail ring', async () => {
  const { session, bundle, calls } = setup(LATE);
  await session.launch(bundle);
  session.end(22);
  assert.ok(calls.includes('fadeOut:1.8'));
});

test('mute survives leaving and relaunching', async () => {
  const { session, bundle } = setup();
  session.toggleMute();
  await session.launch(bundle);
  session.toMenu(bundle);
  assert.equal(session.view.muted, true);
  assert.equal(session.state.muted, true);
});

test('a cleared drill stays stopped, and toMenu forgets it', async () => {
  const { session, bundle, calls, scored, playTo } = setup(chart([{ spotTime: 4 }]));
  const spot = { stem: 'guitar', section: { start: 0, end: 8, label: 'verse' } } as never;
  await session.launch(bundle, { spot });
  assert.equal(session.view.drill?.pass, 1);

  // 60% speed up to full, hitting the one note each time.
  for (let pass = 0; pass < 8 && !session.view.drill?.done; pass++) {
    playTo(4);
    session.laneDown(1, -1000);
    session.keyUp(1, -1000);
    playTo(29);
  }
  assert.equal(session.view.drill?.done, true);
  assert.equal(session.view.phase, 'paused');
  assert.equal(scored.filter((s) => s === 'drillCleared').length, 1);
  assert.ok(!scored.includes('start'));

  session.resume();
  assert.equal(session.view.phase, 'paused');

  calls.length = 0;
  session.toMenu(bundle);
  assert.ok(calls.includes('rate:1'));
  assertNoRunLeft(session);
});

test('the preview button does nothing once a run has started', async () => {
  const { session, bundle, calls } = setup(LATE);
  await session.launch(bundle);
  calls.length = 0;
  session.togglePreview();
  assert.deepEqual(calls, []);
});

const REAL = { song: SOON, audioBuffers: { guitar: new ArrayBuffer(1) } } as PlayableSongBundle;

test('a launch whose decode is superseded starts nothing', async () => {
  const { session, host, scored } = setup();
  host.ready = false;
  await session.launch(REAL, { decode: async () => false });
  assert.equal(session.view.phase, 'title');
  assert.ok(!scored.includes('start'));
});

test('a song that finishes decoding in a hidden tab waits paused', async () => {
  const { session, host, calls } = setup(LATE);
  host.ready = false;
  await session.launch({ ...REAL, song: LATE } as PlayableSongBundle, {
    decode: async () => {
      host.hidden = true;
      return true;
    },
  });
  assert.equal(session.view.phase, 'paused');
  assert.equal(calls.at(-1), 'pause');
});

/** The main thread was busy: the audio is well past the last frame drawn. */
for (const handledLate of [0, 150]) {
  test(`a tap in a busy moment is judged when it was made (handled ${handledLate}ms late)`, async () => {
    const { session, bundle, clock, playTo } = setup(LATE);
    await session.launch(bundle);
    playTo(19.8);
    clock.songTime = 20 + handledLate / 1000;
    session.laneDown(1, performance.now() - handledLate);
    assert.equal(session.state.stems.guitar.noteStatus.n0, 'hit');
  });
}
