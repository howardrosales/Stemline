import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { KAGGLE_DOWNLOADS, kaggleDownloads } from '../../vite.kaggle';

const root = path.resolve(import.meta.dirname, '../..');
const fromRoot = (file: string) => fs.readFileSync(path.join(root, file));

test('the build publishes the kaggle/ files byte for byte', () => {
  const emitted = new Map<string, Buffer>();
  const hook = kaggleDownloads().generateBundle as unknown as (this: unknown) => void;
  hook.call({
    emitFile: (file: { fileName: string; source: Buffer }) => emitted.set(file.fileName, file.source),
  });
  assert.equal(emitted.size, KAGGLE_DOWNLOADS.length);
  for (const name of KAGGLE_DOWNLOADS) {
    assert.deepEqual(emitted.get(`kaggle/${name}`), fromRoot(`kaggle/${name}`));
  }
});

test('every download the game offers is published', () => {
  const section = fromRoot('src/components/highway/KaggleNotebookSection.tsx').toString('utf8');
  const offered = [...section.matchAll(/url: '\/kaggle\/([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(offered.sort(), [...KAGGLE_DOWNLOADS].sort());
});

test('no second copy under public/, which would drift from kaggle/', () => {
  assert.ok(!fs.existsSync(path.join(root, 'public/kaggle')), 'Delete public/kaggle/ and edit kaggle/ only');
});
