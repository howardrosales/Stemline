/**
 * Runs one job in a throwaway worker.
 *
 * The worker says `ready` before anything is sent, so big audio buffers are only
 * transferred (not copied) to a worker that really started. A blocked worker
 * leaves the input untouched for a fallback.
 */

/** Never started; the input is intact. */
export class WorkerUnavailable extends Error {}
/** Died with the job (for example out of memory); transferred buffers are gone. */
export class WorkerCrashed extends Error {}

const START_TIMEOUT_MS = 15_000;

interface Reply<T> {
  ready?: boolean;
  result?: T;
  error?: string;
}

export async function runInWorker<T>(
  load: () => Promise<new () => Worker>,
  input: unknown,
  transfer: Transferable[] = []
): Promise<T> {
  if (typeof Worker === 'undefined') throw new WorkerUnavailable('Workers are not supported.');
  let worker: Worker;
  try {
    const WorkerClass = await load();
    worker = new WorkerClass();
  } catch {
    throw new WorkerUnavailable('The worker could not be created.');
  }

  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new WorkerUnavailable('The worker did not start.')), START_TIMEOUT_MS);
      worker.onmessage = (e: MessageEvent<Reply<T>>) => {
        if (e.data.ready) {
          clearTimeout(timer);
          started = true;
          try {
            worker.postMessage(input, transfer);
          } catch (err) {
            reject(new WorkerUnavailable(String(err)));
          }
        } else if (e.data.error !== undefined) {
          reject(new Error(e.data.error));
        } else {
          resolve(e.data.result as T);
        }
      };
      worker.onerror = () =>
        reject(started ? new WorkerCrashed('The worker stopped.') : new WorkerUnavailable('The worker was blocked.'));
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
