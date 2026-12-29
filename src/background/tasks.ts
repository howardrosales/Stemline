/**
 * CPU-heavy jobs that must not run beside the game on the main thread. Each runs
 * in a worker; without workers it runs here, but only between runs.
 */
import { prepareSong, PreparedSong, PrepareSongInput } from '../audio/prepareSong';
import type { ZipBatchSongEntry } from '../audio/zipLoader';
import { buildShareZip } from '../library/shareBundle';
import { beforeHeavyStep, whenNotPlaying } from './pacing';
import { runInWorker, WorkerCrashed, WorkerUnavailable } from './workerJob';

export type TaskRequest =
  | { kind: 'prepare'; input: PrepareSongInput }
  | { kind: 'zip'; entry: ZipBatchSongEntry; title: string };

async function run<T>(request: TaskRequest, here: () => T | Promise<T>): Promise<T> {
  // Node (tests) has no workers and no game to protect.
  if (typeof window === 'undefined') return here();
  await beforeHeavyStep();
  try {
    return await runInWorker<T>(async () => (await import('./taskWorker.ts?worker&inline')).default, request);
  } catch (err) {
    if (!(err instanceof WorkerUnavailable || err instanceof WorkerCrashed)) throw err;
    await whenNotPlaying();
    return here();
  }
}

export const prepareSongInBackground = (input: PrepareSongInput): Promise<PreparedSong> =>
  run({ kind: 'prepare', input }, () => prepareSong(input));

export const buildShareZipInBackground = (entry: ZipBatchSongEntry, title: string): Promise<Blob> =>
  run({ kind: 'zip', entry, title }, () => buildShareZip(entry, title));
