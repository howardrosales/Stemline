/**
 * Uploading saved songs to the shared library. The queue outlives the share
 * sheet: close it, play, and the songs keep going.
 */
import type { RealStemSongBundle } from '../audio/stemSynth';
import { LibraryError, uploadSong } from '../library/api';
import { savedTrackEntry } from '../library/shareBundle';
import { addActivity, removeActivity, updateActivity } from './activity';
import { createStore } from './store';
import { buildShareZipInBackground } from './tasks';

export type ShareStatus =
  | { state: 'waiting' }
  | { state: 'uploading'; progress: number }
  | { state: 'done' }
  | { state: 'exists'; message: string }
  | { state: 'failed'; message: string };

export interface ShareState {
  /** By saved track id. */
  statuses: Readonly<Record<string, ShareStatus>>;
  /** Set while songs are on their way. */
  batch: { position: number; total: number } | null;
  summary: string | null;
  /** Counts finished batches, so the library knows when to look again. */
  finished: number;
  lastShared: number;
}

export const share = createStore<ShareState>({
  statuses: {},
  batch: null,
  summary: null,
  finished: 0,
  lastShared: 0,
});

let queue: RealStemSongBundle[] = [];
let controller: AbortController | null = null;
let activity = '';
let total = 0;

const plural = (n: number) => `${n} ${n === 1 ? 'song' : 'songs'}`;

function mark(id: string, status: ShareStatus): void {
  share.set((s) => ({ ...s, statuses: { ...s.statuses, [id]: status } }));
}

export function shareTracks(tracks: RealStemSongBundle[], maxSongBytes: number): void {
  if (!tracks.length) return;
  for (const track of tracks) mark(track.song.id, { state: 'waiting' });
  queue.push(...tracks);
  total += tracks.length;
  if (controller) {
    share.set((s) => (s.batch ? { ...s, batch: { ...s.batch, total } } : s));
    return;
  }
  removeActivity(activity);
  activity = addActivity({
    kind: 'share',
    title: 'Sharing songs',
    detail: 'Preparing…',
    state: 'running',
    progress: null,
    action: { label: 'Stop', run: stopSharing },
  });
  controller = new AbortController();
  void run(controller, maxSongBytes);
}

export function stopSharing(): void {
  if (!controller) return;
  controller.abort();
  controller = null;
  queue = [];
  total = 0;
  removeActivity(activity);
  share.set((s) => {
    // Unsent songs can simply be picked again.
    const statuses = Object.fromEntries(
      Object.entries(s.statuses).filter(([, v]) => v.state !== 'waiting' && v.state !== 'uploading')
    );
    const sent = s.lastShared;
    return {
      ...s,
      statuses,
      batch: null,
      summary: sent ? `Stopped after sharing ${plural(sent)}.` : 'Sharing stopped.',
      finished: s.finished + 1,
    };
  });
}

/** Forgets finished results once the sheet showing them is closed. */
export function clearShareResults(): void {
  if (controller) return;
  share.set((s) => ({ ...s, statuses: {}, summary: null }));
}

async function run(mine: AbortController, maxSongBytes: number): Promise<void> {
  const { signal } = mine;
  let position = 0;
  let shared = 0;
  let stopped: string | null = null;
  let failure = '';
  share.set((s) => ({ ...s, summary: null, lastShared: 0 }));

  // One at a time: only one song's audio is in memory, which matters on phones.
  while (queue.length) {
    const track = queue.shift()!;
    const { id, title } = track.song;
    if (stopped) {
      mark(id, { state: 'failed', message: 'Not sent' });
      continue;
    }
    position += 1;
    const label = () => (total > 1 ? `Sharing ${position} of ${total}` : 'Sharing');
    share.set((s) => ({ ...s, batch: { position, total } }));
    mark(id, { state: 'uploading', progress: 0 });
    updateActivity(activity, { title: `${label()} · ${title}`, detail: 'Packing…', progress: null });
    try {
      const entry = savedTrackEntry(track);
      const bundle = await buildShareZipInBackground(entry, entry.title);
      if (signal.aborted) return;
      if (bundle.size > maxSongBytes) {
        throw new Error(
          `${Math.round(bundle.size / 1048576)} MB is over the ${Math.round(maxSongBytes / 1048576)} MB limit`
        );
      }
      updateActivity(activity, { detail: 'Uploading 0%', progress: 0 });
      await uploadSong(
        entry.title,
        bundle,
        (progress) => {
          if (signal.aborted) return;
          const percent = Math.round(progress * 100);
          mark(id, { state: 'uploading', progress: percent / 100 });
          updateActivity(activity, {
            title: `${label()} · ${title}`,
            detail: `Uploading ${percent}%`,
            progress: percent / 100,
          });
        },
        signal
      );
      if (signal.aborted) return;
      shared += 1;
      share.set((s) => ({ ...s, lastShared: shared }));
      mark(id, { state: 'done' });
    } catch (err) {
      if (signal.aborted) return;
      const status = err instanceof LibraryError ? err.status : -1;
      const message = (err as Error).message;
      mark(id, status === 409 ? { state: 'exists', message } : { state: 'failed', message });
      failure ||= message;
      // Offline, locked out, rate limited or full: the rest would fail the same way.
      if ([0, 401, 403, 429, 507].includes(status)) stopped = message;
    }
  }

  const missed = total - shared;
  const summary =
    stopped ?? (missed ? `Shared ${plural(shared)}. ${missed} skipped, see above.` : `Shared ${plural(shared)}.`);
  updateActivity(activity, {
    title: shared ? `Shared ${plural(shared)}` : 'Nothing was shared',
    detail: stopped ?? (missed ? failure || `${missed} skipped` : 'In the shared library'),
    state: missed ? 'error' : 'done',
    progress: null,
    action: undefined,
  });
  controller = null;
  total = 0;
  share.set((s) => ({ ...s, batch: null, summary, finished: s.finished + 1, lastShared: shared }));
}
