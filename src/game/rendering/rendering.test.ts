import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSongRenderIndex,
  lowerBound,
  serializeSongForWorker,
} from './sceneBuilder';
import {
  computeGeometry,
  computeLaneLayout,
  mapScreenToLane,
  PC_HIGHWAY_ASPECT,
  PC_PERSPECTIVE_RATIO,
} from './geometry';
import { laneRgba, whiteRgba, LANE_PALETTE } from './palette';
import { HighwayPainter } from './painter';
import { HighwaySong } from '../types';

function makeSong(): HighwaySong {
  return {
    id: 'test-render-song',
    title: 'Render Test',
    bpm: 120,
    duration: 20,
    nativeLaneCount: 5,
    sections: [],
    beats: [3.0, 1.0, 2.0, 0.5, 4.0],
    downbeats: [1.0, 3.0],
    stems: {
      drums: [
        { id: 'd1', stem: 'drums', spotTime: 1.0, lane: 0, type: 'tap', length: 0, chordId: 'ch1' },
        { id: 'd2', stem: 'drums', spotTime: 1.0, lane: 2, type: 'tap', length: 0, chordId: 'ch1' },
        { id: 'd3', stem: 'drums', spotTime: 1.0, lane: 4, type: 'tap', length: 0, chordId: 'ch1' },
        { id: 'd4', stem: 'drums', spotTime: 2.0, lane: 1, type: 'tap', length: 0 },
      ],
      bass: [
        // Long overlapping hold followed by short hold -> holdMaxTailPrefix must stay monotonic!
        { id: 'b1', stem: 'bass', spotTime: 1.0, lane: 1, type: 'hold', length: 8.0 },
        { id: 'b2', stem: 'bass', spotTime: 2.0, lane: 3, type: 'hold', length: 1.0 },
        { id: 'b3', stem: 'bass', spotTime: 5.0, lane: 0, type: 'hold', length: 2.0 },
        { id: 'b4', stem: 'bass', spotTime: 12.0, lane: 2, type: 'hold', length: 1.5 },
      ],
      guitar: [],
      piano: [],
      other: [],
    },
  };
}

test('lowerBound finds exact first index >= target', () => {
  const arr = new Float64Array([1.0, 2.0, 2.0, 5.0, 9.0]);
  assert.equal(lowerBound(arr, 0.5), 0);
  assert.equal(lowerBound(arr, 1.0), 0);
  assert.equal(lowerBound(arr, 2.0), 1);
  assert.equal(lowerBound(arr, 2.5), 3);
  assert.equal(lowerBound(arr, 9.0), 4);
  assert.equal(lowerBound(arr, 9.1), 5);
});

test('buildSongRenderIndex sorts beats, flags downbeats, indexes chords, and computes holdMaxTailPrefix', () => {
  const song = makeSong();
  const payload = serializeSongForWorker(song);
  const idx = buildSongRenderIndex(payload);

  assert.deepEqual(Array.from(idx.beats), [0.5, 1.0, 2.0, 3.0, 4.0]);
  assert.deepEqual(Array.from(idx.beatIsDownbeat), [0, 1, 0, 1, 0]);

  // Chords
  assert.equal(idx.stems.drums.chordCount, 1);
  assert.equal(idx.stems.drums.chordMemberCounts[0], 3);
  assert.equal(idx.stems.drums.chordIdx[0], 0);
  assert.equal(idx.stems.drums.chordIdx[1], 0);
  assert.equal(idx.stems.drums.chordIdx[2], 0);
  assert.equal(idx.stems.drums.chordIdx[3], -1);

  // Overlapping long hold b1 (tail 9.0) followed by shorter holds b2 (tail 3.0) and b3 (tail 7.0)
  const bass = idx.stems.bass;
  assert.equal(bass.holdCount, 4);
  assert.deepEqual(Array.from(bass.holdTailTimes), [9.0, 3.0, 7.0, 13.5]);
  assert.deepEqual(Array.from(bass.holdMaxTailPrefix), [9.0, 9.0, 9.0, 13.5]);

  // Binary searching holdMaxTailPrefix for songTime - 1.2 = 6.8 MUST still include b1 (index 0)!
  const firstCandidate = lowerBound(bass.holdMaxTailPrefix, 6.8, bass.holdCount);
  assert.equal(firstCandidate, 0);
});

test('computeGeometry and mapScreenToLane behave accurately on compact and desktop viewports', () => {
  const mobile = computeGeometry(390, 844, 2);
  assert.equal(mobile.isCompact, true);
  assert.equal(mapScreenToLane(mobile, 10, 60, 4), -1);
  assert.equal(mapScreenToLane(mobile, 10, mobile.topY - 20, 4), 0);
  assert.equal(mapScreenToLane(mobile, 10, mobile.judgeY, 4), 0);
  assert.equal(mapScreenToLane(mobile, 380, mobile.judgeY, 4), 3);

  const desktop = computeGeometry(1280, 720, 1);
  assert.equal(desktop.isCompact, false);
  assert.equal(mapScreenToLane(desktop, 10, desktop.judgeY, 5), -1);
  assert.equal(mapScreenToLane(desktop, desktop.centerX, desktop.judgeY, 5), 2);
  const layout5 = computeLaneLayout(desktop, 5);
  assert.equal(layout5.judgeCenters.length, 5);
  assert.ok(layout5.topEdges[0] < layout5.topEdges[5]);
});

test('palette RGBA LUT caches strings and matches expected RGB channels', () => {
  const c1 = laneRgba(0, 0.5);
  const c2 = laneRgba(0, 0.5);
  assert.equal(c1, c2);
  const [r, g, b] = LANE_PALETTE[0].rgb;
  assert.ok(c1.startsWith(`rgba(${r},${g},${b},`));
  assert.equal(whiteRgba(0), 'rgba(244,242,237,0.000)');
  assert.equal(whiteRgba(1), 'rgba(244,242,237,1.000)');
});

test('highway proportions, perspective, and lookahead scale match the PC look across desktop and mobile', () => {
  const desktop = computeGeometry(1280, 720, 1);
  const mobile = computeGeometry(390, 844, 2);
  const shortLandscape = computeGeometry(900, 380, 2);

  for (const g of [desktop, mobile, shortLandscape]) {
    const aspect = g.depthSpan / g.judgeHalfW;
    assert.ok(
      Math.abs(aspect - PC_HIGHWAY_ASPECT) < 0.001,
      `expected aspect ${PC_HIGHWAY_ASPECT.toFixed(4)}, got ${aspect.toFixed(4)} for ${g.w}x${g.h}`
    );
    assert.ok(
      Math.abs(g.perspectiveRatio - PC_PERSPECTIVE_RATIO) < 0.001,
      `expected perspective ${PC_PERSPECTIVE_RATIO.toFixed(4)}, got ${g.perspectiveRatio.toFixed(4)} for ${g.w}x${g.h}`
    );
    assert.equal(g.lookaheadScale, desktop.lookaheadScale);
  }

  assert.equal(desktop.unitScale, 1);
  assert.ok(mobile.unitScale < 0.6 && mobile.unitScale > 0.5);

  // Desktop keeps the exact reference judgment-line pixel velocity
  const baseLookahead = 1.9 / 0.8;
  const refTopY = Math.max(100, desktop.h * 0.145);
  const refSpan = desktop.judgeY - refTopY;
  const oldVelocity = (3.2 * refSpan) / baseLookahead;
  const newVelocity =
    (desktop.perspectiveRatio * desktop.depthSpan) / (baseLookahead * desktop.lookaheadScale);
  assert.ok(Math.abs(newVelocity - oldVelocity) < 0.01);
});

test('HighwayPainter renders notes with zero per-note setTransform calls and settles timing cues cleanly', () => {
  let setTransformCalls = 0;
  const noop = () => {};
  const fakeGrad = { addColorStop: noop };
  const makeCtx = () => {
    const canvas: Record<string, unknown> = { width: 390, height: 844 };
    const ctx: Record<string, unknown> = {
      canvas,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      lineCap: 'butt',
      font: '',
      textAlign: '',
      textBaseline: '',
      createLinearGradient: () => fakeGrad,
      createRadialGradient: () => fakeGrad,
      setTransform: () => {
        setTransformCalls += 1;
      },
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      fillText: noop,
      drawImage: noop,
      strokeText: noop,
      strokeRect: noop,
      ellipse: noop,
      arc: noop,
    };
    canvas.getContext = () => ctx;
    return ctx as unknown as CanvasRenderingContext2D;
  };

  const painter = new HighwayPainter(makeCtx(), 390, 844, 2, () => makeCtx().canvas);
  painter.setSongIndex(buildSongRenderIndex(makeSong()));

  // Warm static + glow layers once
  painter.render(1 / 60, {
    phase: 'playing',
    activeStem: 'drums',
    laneCount: 4,
    scrollSpeed: 1,
    songTime: 0.5,
    ducked: false,
    pressedMask: 0,
    clockRate: 1,
  });

  setTransformCalls = 0;
  painter.showTimingFeedback(-0.075, false);
  assert.equal(painter.isIdle('paused'), false);
  painter.render(1 / 60, {
    phase: 'playing',
    activeStem: 'drums',
    laneCount: 4,
    scrollSpeed: 1,
    songTime: 0.6,
    ducked: false,
    pressedMask: 1,
    clockRate: 1,
  });
  assert.equal(setTransformCalls, 0);

  // With default venue motion enabled, paused keeps the ambient venue animating
  painter.render(0.6, {
    phase: 'paused',
    activeStem: 'drums',
    laneCount: 4,
    scrollSpeed: 1,
    songTime: 0.6,
    ducked: false,
    pressedMask: 0,
    clockRate: 0,
    motion: true,
  });
  assert.equal(painter.isIdle('paused'), false);
  // Advance past cue maxLife with motion disabled so paused state becomes idle
  painter.render(0.6, {
    phase: 'paused',
    activeStem: 'drums',
    laneCount: 4,
    scrollSpeed: 1,
    songTime: 0.6,
    ducked: false,
    pressedMask: 0,
    clockRate: 0,
    motion: false,
  });
  assert.equal(painter.isIdle('paused'), true);

  // Switching stems while paused with motion disabled swaps instantly and stays idle
  painter.render(1 / 60, {
    phase: 'paused',
    activeStem: 'bass',
    laneCount: 4,
    scrollSpeed: 1,
    songTime: 0.6,
    ducked: false,
    pressedMask: 0,
    clockRate: 0,
    motion: false,
  });
  assert.equal(painter.isIdle('paused'), true);

  // An out-of-window value on a hit stays silent
  painter.showTimingFeedback(0.15, false);
  assert.equal(painter.isIdle('paused'), true);

  // Pocket hits and misses are both called out, then settle
  for (const [delta, miss] of [[0.015, false], [0.12, true]] as const) {
    painter.showTimingFeedback(delta, miss);
    assert.equal(painter.isIdle('paused'), false);
    painter.render(0.6, {
      phase: 'paused',
      activeStem: 'bass',
      laneCount: 4,
      scrollSpeed: 1,
      songTime: 0.6,
      ducked: false,
      pressedMask: 0,
      clockRate: 0,
      motion: false,
    });
    assert.equal(painter.isIdle('paused'), true);
  }

  // Active late hit inside the symmetric window triggers cue cleanly
  painter.showTimingFeedback(0.075, false);
  assert.equal(painter.isIdle('paused'), false);
});


