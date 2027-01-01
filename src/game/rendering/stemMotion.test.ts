import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StemMotionSet } from '../../model/stemMotion';
import type { StemId } from '../types';
import { computeGeometry } from './geometry';
import type { AnyCanvas, AnyCanvasCtx } from './paint/canvas';
import { PlayedHits, engagementFor, heldLanes, streakAt } from './paint/earned';
import { NOTE_HIT, NOTE_HOLDING, NOTE_MISSED, NOTE_PENDING } from './protocol';
import { buildSongRenderIndex } from './sceneBuilder';
import { MotionFrame, StemMotionFx, lastAtOrBefore, punchStrength } from './paint/stemMotion';

/** A canvas that only counts what is painted on it. */
function recorder() {
  const calls: string[] = [];
  const painted = new Set(['drawImage', 'fill', 'stroke', 'fillRect']);
  const gradient = { addColorStop() {} };
  const ctx = new Proxy({ globalAlpha: 1, globalCompositeOperation: 'source-over' } as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      if (key.startsWith('create')) return () => gradient;
      return () => {
        if (painted.has(key)) calls.push(key);
      };
    },
  }) as unknown as AnyCanvasCtx;
  return { ctx, calls };
}

const track = {
  level: new Uint8Array(200).fill(200),
  times: Float32Array.from([1]),
  power: Float32Array.from([1]),
};
const motion: StemMotionSet = { drums: track, bass: track, guitar: track, piano: track };
const STEMS: StemId[] = ['drums', 'bass', 'guitar', 'piano'];

/** Every part has a tap at 1 s and 1.5 s, and a sustain from 2 s to 4 s. */
const notes = [1, 1.5, 2].map((spotTime, i) => ({
  id: `n${i}`,
  spotTime,
  lane: i,
  type: i === 2 ? ('hold' as const) : ('tap' as const),
  length: i === 2 ? 2 : 0,
}));
const chart = buildSongRenderIndex({
  id: 'test',
  duration: 10,
  beats: [],
  downbeats: [],
  stems: { drums: notes, bass: notes, guitar: notes, piano: notes },
}).stems;
const statuses = (...codes: number[]) => Uint8Array.from(codes);
const FIRST_HIT = statuses(NOTE_HIT, NOTE_PENDING, NOTE_PENDING);

function paint(frame: Partial<MotionFrame>, width = 390, height = 844) {
  const fx = new StemMotionFx(
    () => ({ width: 1, height: 1, getContext: () => recorder().ctx }) as unknown as AnyCanvas
  );
  fx.setMotion(motion);
  fx.setChart(chart);
  const { ctx, calls } = recorder();
  const g = computeGeometry(width, height, 1);
  const full = { stem: 'drums', songTime: 1.05, fullBand: false, presence: 1, lowDetail: false, dt: 1, status: FIRST_HIT, ...frame } as MotionFrame;
  fx.drawBehind(ctx, g, full);
  fx.drawEdges(ctx, g, full);
  return { calls, ctx };
}

test('every part moves the stage, on phones and desktops, and leaves the canvas as it was', () => {
  for (const stem of STEMS) {
    for (const [w, h] of [[390, 844], [1280, 720]]) {
      const { calls, ctx } = paint({ stem }, w, h);
      assert.ok(calls.length > 0, `${stem} at ${w}x${h}`);
      assert.equal(ctx.globalAlpha, 1);
      assert.equal(ctx.globalCompositeOperation, 'source-over');
    }
  }
});

test('the stage is still while the part is muted by a miss', () => {
  for (const stem of STEMS) assert.equal(paint({ stem, presence: 0 }).calls.length, 0);
});

test('full band adds the other parts', () => {
  assert.ok(paint({ fullBand: true }).calls.length > paint({}).calls.length);
});

test('finds the newest hit at a song time', () => {
  assert.equal(lastAtOrBefore([1, 2, 3], 0.5), -1);
  assert.equal(lastAtOrBefore([1, 2, 3], 2), 1);
  assert.equal(lastAtOrBefore([1, 2, 3], 9), 2);
});

test('a drum roll cannot strobe', () => {
  assert.equal(punchStrength([1, 1.5], [1, 1], 1, 0.4), 1);
  assert.ok(punchStrength([1, 1.1], [1, 1], 1, 0.4) < 0.4);
  // Quiet hats in between do not damp the backbeat.
  assert.equal(punchStrength([1, 1.4, 1.5], [1, 0.2, 1], 2, 0.4), 1);
});

test('a note left to go by moves nothing, however loud the recording', () => {
  for (const stem of STEMS) {
    for (const fullBand of [false, true]) {
      const untouched = paint({ stem, fullBand, status: statuses(0, 0, 0) });
      assert.equal(untouched.calls.length, 0, `${stem} before any hit`);
      const passed = paint({ stem, fullBand, status: statuses(NOTE_MISSED, 0, 0) });
      assert.equal(passed.calls.length, 0, `${stem} after a miss`);
    }
  }
});

test('the show builds with the streak and a miss ends it', () => {
  const at = (codes: Uint8Array, t: number) => streakAt(chart.drums, codes, t);
  assert.equal(at(statuses(NOTE_HIT, NOTE_HIT, 0), 1.5), 2);
  assert.equal(at(statuses(NOTE_HIT, NOTE_MISSED, 0), 1.6), 0);
  assert.equal(at(statuses(NOTE_MISSED, NOTE_HIT, 0), 1.6), 1);
  // A note still inside its window does not break the run; one long gone does.
  assert.equal(at(statuses(NOTE_HIT, 0, 0), 1.55), 1);
  assert.equal(at(statuses(NOTE_HIT, 0, 0), 1.95), 0);
  assert.equal(engagementFor(0), 0);
  assert.ok(engagementFor(1) >= 0.5 && engagementFor(1) < engagementFor(8));
  assert.equal(engagementFor(99), 1);
});

test('an effect starts when the tap is seen, and a chord is one stronger hit', () => {
  const chord = buildSongRenderIndex({
    id: 'chord',
    duration: 5,
    beats: [],
    downbeats: [],
    stems: {
      drums: [
        { id: 'a', spotTime: 1, lane: 0, type: 'tap', length: 0 },
        { id: 'b', spotTime: 1, lane: 3, type: 'tap', length: 0 },
      ],
      bass: [],
      guitar: [],
      piano: [],
    },
  }).stems.drums;
  const hits = new PlayedHits();
  hits.read(chord, statuses(NOTE_HIT, NOTE_HIT), 1.06, null);
  assert.equal(hits.count, 1);
  assert.equal(hits.times[0], 1.06);
  assert.equal(hits.lanes[0], 0b1001);
  assert.ok(hits.power[0] > 0.7);
  hits.read(chord, statuses(NOTE_HIT, NOTE_HIT), 1.2, null);
  assert.equal(hits.times[0], 1.06);
  // Restarted: the notes are pending again and nothing carries over.
  hits.read(chord, statuses(0, 0), 0.9, null);
  assert.equal(hits.count, 0);
});

test('a held sustain keeps its lane ringing until it is let go', () => {
  assert.equal(heldLanes(chart.guitar, statuses(1, 1, NOTE_HOLDING), 3), 1 << 2);
  assert.equal(heldLanes(chart.guitar, statuses(1, 1, NOTE_HIT), 3), 0);
  assert.ok(paint({ stem: 'guitar', songTime: 3, status: statuses(NOTE_HIT, NOTE_HIT, NOTE_HOLDING) }).calls.length > 0);
});
