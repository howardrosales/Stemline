import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGeometry, computeLaneLayout } from './geometry';
import { StageLayers } from './paint/stageLayers';

/** A surface whose context accepts every call and draws nothing. */
function fakeSurface(width: number, height: number) {
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, key) =>
      key in target ? target[key] : key === 'createLinearGradient' ? () => gradient : () => {},
  });
  return { width, height, getContext: () => ctx } as unknown as OffscreenCanvas;
}

const geometry = computeGeometry(390, 844, 2);
const layout = computeLaneLayout(geometry);
/** Order: drums, bass, guitar, piano. */
const shown = (layers: StageLayers) => Array.from(layers.weights, (w) => Math.round(w * 100) / 100);
const draw = (layers: StageLayers, dt: number) =>
  layers.drawDeck(fakeSurface(1, 1).getContext('2d')!, geometry, dt);

test('a change of part blends the materials over', () => {
  const layers = new StageLayers(fakeSurface);
  layers.ensureDeck(geometry, layout, 'drums', true);
  assert.deepEqual(shown(layers), [1, 0, 0, 0]);

  layers.ensureDeck(geometry, layout, 'bass', true);
  assert.deepEqual(shown(layers), [1, 0, 0, 0]);
  draw(layers, 0.15);
  assert.deepEqual(shown(layers), [0.5, 0.5, 0, 0]);
  draw(layers, 0.2);
  assert.deepEqual(shown(layers), [0, 1, 0, 0]);
  assert.equal(layers.fading, false);
});

test('switching again mid-blend carries on from what is on screen', () => {
  const layers = new StageLayers(fakeSurface);
  layers.ensureDeck(geometry, layout, 'drums', true);
  layers.ensureDeck(geometry, layout, 'bass', true);
  draw(layers, 0.15);
  layers.ensureDeck(geometry, layout, 'piano', true);
  assert.deepEqual(shown(layers), [0.5, 0.5, 0, 0]);
  draw(layers, 0.15);
  assert.deepEqual(shown(layers), [0.25, 0.25, 0, 0.5]);
});

test('a resize repaints at once, without blending from the old size', () => {
  const layers = new StageLayers(fakeSurface);
  layers.ensureDeck(geometry, layout, 'drums', true);
  const turned = computeGeometry(844, 390, 2);
  layers.markStale();
  layers.ensureDeck(turned, computeLaneLayout(turned), 'drums', true);
  assert.equal(layers.fading, false);
});

test('with motion off a change of part is immediate', () => {
  const layers = new StageLayers(fakeSurface);
  layers.ensureDeck(geometry, layout, 'drums', false);
  layers.ensureDeck(geometry, layout, 'guitar', false);
  assert.equal(layers.fading, false);
  assert.deepEqual(shown(layers), [0, 0, 1, 0]);
});
