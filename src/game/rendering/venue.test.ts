import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry } from './geometry';
import { MOODS, moodGain, roadHalfAt, stageLayout, vanishingY, venueArches } from './stageModel';
import { VenueAir, type AirFrame } from './venueAir';

const SIZES = [
  [320, 568],
  [390, 844],
  [844, 390],
  [768, 1024],
  [1280, 720],
  [2560, 1080],
] as const;

test('the vanishing point is where the road edges would meet', () => {
  for (const [w, h] of SIZES) {
    const g = computeGeometry(w, h, 1);
    const y = vanishingY(g);
    assert.ok(y < g.topY, 'above the far end of the road');
    const half = g.topHalfW + ((y - g.topY) / g.depthSpan) * g.halfWDiff;
    assert.ok(Math.abs(half) < 1e-6);
    assert.ok(roadHalfAt(g, g.judgeY) > 0);
  }
});

test('the arches nest from far to near and stay drawable at any size', () => {
  for (const [w, h] of [...SIZES, [1, 1], [120, 600], [900, 200]]) {
    const g = computeGeometry(w, h, 1);
    const arches = venueArches(g, stageLayout(g));
    assert.equal(arches.length, 3);
    arches.forEach((arch, i) => {
      // A canvas ellipse throws on a negative radius, also after the steel's width.
      assert.ok(arch.rx > 12 && arch.ry > 12, `${w}x${h}`);
      if (i) assert.ok(arch.rx > arches[i - 1].rx && arch.ry > arches[i - 1].ry, `${w}x${h}`);
    });
  }
});

test('pale house colours are eased back, deep ones are not', () => {
  const gains = Object.fromEntries(MOODS.map((m) => [m.name, moodGain(m)]));
  for (const gain of Object.values(gains)) assert.ok(gain >= 0.62 && gain <= 1);
  assert.equal(gains['Blue Hour'], 1);
  assert.ok(gains['Arena'] < gains['Velvet Lounge']);
});

/** How many sprites one frame of air puts on screen. */
function blits(frame: Partial<AirFrame>): number {
  let count = 0;
  const grad = { addColorStop: () => {} };
  const noop = () => {};
  const makeCtx = () => {
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      fillRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      fill: noop,
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      drawImage: () => {
        count += 1;
      },
    };
    return ctx;
  };
  const surface = () => {
    const ctx = makeCtx();
    return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
  };
  const g = computeGeometry(1280, 720, 1);
  const screen = makeCtx();
  new VenueAir(surface).draw(screen as unknown as CanvasRenderingContext2D, g, stageLayout(g), MOODS[0], {
    clock: 3,
    pulse: 0,
    energy: 0,
    presence: 1,
    lowDetail: false,
    ...frame,
  });
  // The screen is handed back as it was found.
  assert.equal(screen.globalAlpha, 1);
  assert.equal(screen.globalCompositeOperation, 'source-over');
  return count;
}

test('the air stays within its budget and thins out on a slow device', () => {
  const full = blits({ energy: 1 });
  assert.ok(full <= 34, `${full} blits`);
  // Only the glow behind the kit and one bank of haze.
  assert.equal(blits({ lowDetail: true }), 2);
});

test('a built-up run lights the house behind the crowd', () => {
  assert.equal(blits({ energy: 0.75 }), blits({ energy: 0.25 }) + 2);
});
