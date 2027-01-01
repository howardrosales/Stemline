/** Bends, slides and vibrato are one note; hammer-ons and trills are several (`guitarBends.ts`). */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SourceEvent } from './common';
import { SR } from './dsp';
import { foldGuitarBends } from './guitarBends';

type Curve = (t: number) => number;
const LEAD = 0.2;

/** One string whose pitch follows `curve`, with a continuous phase: nothing is re-picked. */
function string(curve: Curve): Float32Array {
  const pcm = new Float32Array(Math.round(1.5 * SR));
  let phase = 0;
  for (let i = 0; i < SR; i++) {
    const t = i / SR;
    phase += (2 * Math.PI * 440 * 2 ** ((curve(t) - 69) / 12)) / SR;
    let v = 0;
    for (let h = 1; h <= 6; h++) v += Math.sin(h * phase) / h;
    pcm[i + Math.round(LEAD * SR)] = 0.2 * v * Math.exp(-t / 2);
  }
  return pcm;
}

/** What a transcriber writes for it: the curve in whole semitones. */
function written(curve: Curve): SourceEvent[] {
  const out: SourceEvent[] = [];
  for (let t = 0; t < 1; t += 0.005) {
    const pitch = Math.round(curve(t));
    const last = out[out.length - 1];
    if (!last || last.pitch !== pitch) out.push({ onset: LEAD + t, offset: LEAD + t + 0.005, pitch });
    else last.offset = LEAD + t + 0.005;
  }
  return out;
}

const ramp = (a: number, b: number): Curve => (t) => a + (b - a) * Math.min(1, Math.max(0, (t - 0.2) / 0.18));
const steps = (pitches: number[], each: number): Curve => (t) => pitches[Math.min(pitches.length - 1, Math.floor(t / each))];
const fold = (curve: Curve, struck = false) => foldGuitarBends(written(curve), string(curve), () => struck);

test('a bend, its release, a slide and a vibrato are each one held note', () => {
  for (const base of [45, 64, 76]) {
    const gestures: Curve[] = [
      ramp(base, base + 2),
      ramp(base + 2, base),
      ramp(base, base + 4),
      (t) => base + (t > 0.2 ? 0.8 * Math.sin(2 * Math.PI * 5.5 * (t - 0.2)) : 0),
    ];
    for (const curve of gestures) {
      const out = fold(curve);
      assert.equal(out.length, 1, `${base}: ${written(curve).map((e) => e.pitch)}`);
      assert.ok(out[0].offset! > LEAD + 0.99, 'held to where the gesture ends');
    }
  }
});

test('hammer-ons, pull-offs, trills and legato runs keep every note', () => {
  for (const base of [45, 64, 76]) {
    const played: Curve[] = [
      steps([base, base + 2], 0.25),
      steps([base + 1, base], 0.25),
      steps([base, base + 1, base, base + 1, base, base + 1], 0.11),
      steps([base, base + 2, base + 3, base + 2, base], 0.12),
      steps([base, base + 1, base + 2, base + 3], 0.1),
    ];
    for (const curve of played) assert.equal(fold(curve).length, written(curve).length, `${base}`);
  }
});

test('a picked note is never folded away', () => {
  const curve = ramp(64, 66);
  assert.equal(fold(curve, true).length, written(curve).length);
});
