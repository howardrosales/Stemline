import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ADT_TO_GM, normalizeDrumClasses } from './drumClasses';

function parseKaggleDrumMap(pySource: string): Record<number, number> {
  const block = pySource.match(/ADT_TO_GM\s*=\s*\{([\s\S]*?)\}/);
  assert.ok(block, 'Expected ADT_TO_GM dict in kaggle/stemline_kaggle.ipynb');
  const map: Record<number, number> = {};
  for (const [, k, v] of block[1].matchAll(/(\d+)\s*:\s*(\d+)/g)) {
    map[Number(k)] = Number(v);
  }
  return map;
}

test('ADT_TO_GM matches kaggle/stemline_kaggle.ipynb exactly', () => {
  const kagglePath = path.resolve(import.meta.dirname, '../../kaggle/stemline_kaggle.ipynb');
  const notebook = JSON.parse(fs.readFileSync(kagglePath, 'utf8')) as {
    cells: Array<{ source: string | string[] }>;
  };
  const source = notebook.cells[0].source;
  const pySource = Array.isArray(source) ? source.join('') : source;
  assert.deepEqual(parseKaggleDrumMap(pySource), { ...ADT_TO_GM });
});

test('normalizeDrumClasses converts adt-str classes once and skips gm-mapped bundles', () => {
  const raw: { drumMap?: string; modelsRun: string[]; events: { drums: Array<{ class: number }> } } = {
    modelsRun: ['adt-str-tau-0.8'],
    events: { drums: [{ class: 46 }, { class: 50 }, { class: 36 }] },
  };
  const once = normalizeDrumClasses(raw);
  assert.equal(once.drumMap, 'gm');
  assert.deepEqual(
    once.events.drums.map((e) => e.class),
    [49, 54, 36],
  );
  const twice = normalizeDrumClasses(once);
  assert.equal(twice, once);
});
