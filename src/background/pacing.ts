/**
 * Keeps background work (import, charting, sharing) out of the game's way.
 *
 * Rules:
 *   - Main-thread loops run in short slices and hand the frame back.
 *   - A heavy step (audio decode, chart worker) never starts while the game is
 *     decoding the song the player is waiting for.
 *   - Very weak devices hold heavy steps until the run is paused or over.
 *
 * Nothing the player is waiting for ever waits on this module.
 */

/** Slice length for main-thread work: during a run, and otherwise. */
const PLAYING_SLICE_MS = 3;
const IDLE_SLICE_MS = 12;
/** Space between heavy steps during a run, so memory can be reclaimed gently. */
const PLAYING_GAP_MS = 150;

const nav = (typeof navigator !== 'undefined' ? navigator : undefined) as
  | { deviceMemory?: number; hardwareConcurrency?: number }
  | undefined;
/** No spare core or memory for work beside a run. */
const CONSTRAINED = (nav?.deviceMemory ?? 8) <= 2 || (nav?.hardwareConcurrency ?? 8) <= 2;

let playing = false;
let foreground = 0;
const waiters = new Set<() => void>();

const changed = () => {
  for (const check of [...waiters]) check();
};

/** The game tells us when a run is on screen and moving. */
export function setGameplayActive(active: boolean): void {
  if (playing === active) return;
  playing = active;
  changed();
}

/** Held while the game decodes a song the player asked for. Returns the release. */
export function holdForForeground(): () => void {
  foreground += 1;
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    foreground -= 1;
    changed();
  };
}

function until(ready: () => boolean): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const check = () => {
      if (!ready()) return;
      waiters.delete(check);
      resolve();
    };
    waiters.add(check);
  });
}

/** For work that would freeze the page (only used when workers are unavailable). */
export const whenNotPlaying = (): Promise<void> => until(() => !playing);

/** Waits until it is safe to start a decode or a worker. */
export async function beforeHeavyStep(): Promise<void> {
  await until(() => foreground === 0 && !(playing && CONSTRAINED));
  if (playing) await new Promise((resolve) => setTimeout(resolve, PLAYING_GAP_MS));
}

/** A task-queue hop that background tabs do not throttle to once a second. */
function nextTask(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise((resolve) => setTimeout(resolve, 0));
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Gives the page a turn. During a run that means: after the next frame. */
function yieldToPage(): Promise<void> {
  if (!playing || typeof requestAnimationFrame === 'undefined' || document.hidden) return nextTask();
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void nextTask().then(resolve);
    };
    // Frames stop if the tab is hidden meanwhile; the timer covers that.
    const timer = setTimeout(finish, 100);
    requestAnimationFrame(finish);
  });
}

/**
 * For long loops: call between small chunks. It only yields once the current
 * slice has used up its time, so idle imports stay fast.
 */
export function createSlicer(): () => Promise<void> {
  let started = performance.now();
  return async () => {
    if (performance.now() - started < (playing ? PLAYING_SLICE_MS : IDLE_SLICE_MS)) return;
    await yieldToPage();
    started = performance.now();
  };
}

/** Runs jobs one at a time, in the order they were asked for. */
export function createLock(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job);
    tail = run.catch(() => {});
    return run;
  };
}
