import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { STORAGE_KEYS } from './keys';

test('only src/storage reads or writes browser storage', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const offenders = (readdirSync(src, { recursive: true }) as string[]).filter(
    (file) =>
      /\.tsx?$/.test(file) &&
      !/\.test\.tsx?$/.test(file) &&
      relative(src, join(src, file)).split(sep)[0] !== 'storage' &&
      // A use, not a mention in a comment.
      /\b(localStorage|sessionStorage)\s*[.[)]|\bindexedDB\s*\./.test(readFileSync(join(src, file), 'utf8'))
  );
  assert.deepEqual(offenders, []);
});

test('the names players already have data saved under have not changed', () => {
  assert.deepEqual(STORAGE_KEYS, {
    libraryDb: 'stemline-library-v1',
    trackStore: 'tracks',
    records: 'stemline-records-v1',
    bestMisses: 'stemline-best-misses-v1',
    prefs: 'stemline-prefs-v1',
    tiers: 'stemline-tiers-v1',
    scroll: 'stemline-scroll-v1',
    career: 'stemline-career-v1',
    sceneTake: 'stemline-scene-take',
    libraryCode: 'stemline-library-code',
    ownerKey: 'stemline-owner-key',
  });
});
