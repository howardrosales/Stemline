import assert from 'node:assert/strict';
import test from 'node:test';
import { RECEPTOR_BACK_DEPTH, computeGeometry, computeLaneLayout, depthToY } from './geometry';
import { HoldRibbons } from './paint/holdRibbons';
import type { NoteFrame } from './paint/noteFrame';
import { DRUM_TILT, DRUM_WALL, drawDrumNote } from './paint/drumShape';
import { drumPadEllipse, emptyReceptorShape, setReceptorShape } from './paint/receptorFace';
import { LANE_PALETTE } from './palette';
import { ActiveHolds } from './paint/sustains';
import { NOTE_HOLDING, NOTE_MISSED, NOTE_PENDING } from './protocol';
import { buildSongRenderIndex } from './sceneBuilder';

const g = computeGeometry(1280, 720, 1);
const empty: [] = [];
const index = buildSongRenderIndex({
  id: 's',
  duration: 20,
  beats: [],
  downbeats: [],
  stems: {
    drums: [{ id: 'h', spotTime: 10, lane: 2, type: 'hold', length: 1 }],
    bass: empty,
    guitar: empty,
    piano: empty,
  },
});

/** Draws the one sustain and reports the lowest row it reached. */
function drawSustain(status: number, songTime: number, dropped = 0) {
  let lowest = -Infinity;
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key) => {
      if (key === 'moveTo' || key === 'lineTo') return (_x: number, y: number) => (lowest = Math.max(lowest, y));
      if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
      return key in target ? target[key as string] : () => {};
    },
  }) as unknown as CanvasRenderingContext2D;
  const frame: NoteFrame = {
    part: 'drums',
    stem: index.stems.drums,
    statuses: Uint8Array.of(status),
    dropped: Uint8Array.of(dropped),
    songTime,
    lookahead: 2,
    dimFactor: 1,
    stageAlpha: 1,
    isTitle: false,
    halfSpanSec: 0.03,
    minSearchTime: songTime - 3,
    maxSearchTime: songTime + 3,
  };
  const ribbons = new HoldRibbons();
  ribbons.draw(ctx, g, frame, new ActiveHolds());
  return { lowest, overPads: ribbons.overPads };
}

const padEdge = depthToY(g, RECEPTOR_BACK_DEPTH) + 0.01;

test('a held or dropped sustain ends at the far edge of its pad', () => {
  for (const drawn of [drawSustain(NOTE_HOLDING, 10.2), drawSustain(NOTE_MISSED, 10.2, 1)]) {
    assert.ok(drawn.lowest <= padEdge, `${drawn.lowest} > ${padEdge}`);
    assert.equal(drawn.overPads, 0);
  }
});

test('a sustain passing unheld asks for the rim of its pad to be redrawn', () => {
  assert.equal(drawSustain(NOTE_PENDING, 10.05).overPads, 1 << 2);
  assert.equal(drawSustain(NOTE_MISSED, 10.3).overPads, 1 << 2);
  // Not there yet.
  assert.equal(drawSustain(NOTE_PENDING, 9).overPads, 0);
});

test('a pressed pad sits lower, and its outline stays around the housing', () => {
  const layout = computeLaneLayout(g);
  const rest = setReceptorShape(emptyReceptorShape(), g, layout, 1, false, 0);
  const down = setReceptorShape(emptyReceptorShape(), g, layout, 1, true, 0);
  const rim = setReceptorShape(emptyReceptorShape(), g, layout, 1, true, 0, 1);
  assert.ok(down.backY > rest.backY);
  assert.ok(rim.backY < down.backY && rim.frontY > down.frontY);
  assert.ok(rim.backHalfW > down.backHalfW && rim.frontHalfW > down.frontHalfW);
});

test('a drum note fits inside the head of its pad', () => {
  const layout = computeLaneLayout(g);
  const pad = drumPadEllipse(setReceptorShape(emptyReceptorShape(), g, layout, 0, false, 0));
  const noteRx = layout.judgeLaneW * 0.34;
  assert.ok(noteRx < pad.rx, `${noteRx} >= ${pad.rx}`);
  assert.ok(noteRx * DRUM_TILT < pad.ry);
  // Neighbouring pads never touch.
  assert.ok(pad.rx * 2 < layout.judgeLaneW);
});

test('a drum note is centred on the line when it is due to be struck', () => {
  const ys: number[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (target, key) => {
      // Skip the contact shadow, which hangs below the drum by design.
      if (key === 'ellipse') return (_x: number, y: number, _rx: number, ry: number) => ys.push(y - ry, y + ry);
      return key in target ? target[key as string] : () => {};
    },
  }) as unknown as CanvasRenderingContext2D;
  const rx = computeLaneLayout(g).judgeLaneW * 0.34;
  drawDrumNote(ctx, 0, g.judgeY - (rx * DRUM_WALL) / 2, rx, LANE_PALETTE[0]);
  const drum = ys.slice(2);
  assert.ok(Math.abs((Math.min(...drum) + Math.max(...drum)) / 2 - g.judgeY) < 0.5);
});
