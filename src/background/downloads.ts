/**
 * Downloads from the shared library. They live here, not in the library panel,
 * so they carry on while the player switches tabs or plays.
 */
import type { ImportOutcome } from '../components/SongMenu';
import { downloadSong, LibrarySong, saveToDevice } from '../library/api';
import { addActivity, removeActivity, updateActivity } from './activity';
import { createLock, whenNotPlaying } from './pacing';
import { createStore } from './store';

export interface Download {
  phase: 'waiting' | 'downloading' | 'adding';
  fraction: number;
}

/** By library song id. Absent once finished. */
export const downloads = createStore<Readonly<Record<string, Download>>>({});

/** One transfer at a time: kinder to phone memory and to slow connections. */
const oneAtATime = createLock();

function mark(id: string, download: Download | null): void {
  downloads.set((all) => {
    const next = { ...all };
    if (download) next[id] = download;
    else delete next[id];
    return next;
  });
}

export function startDownload(
  song: LibrarySong,
  destination: 'game' | 'file',
  importFile: (file: File) => Promise<ImportOutcome>
): void {
  if (downloads.get()[song.id]) return;
  const controller = new AbortController();
  const activity = addActivity({
    kind: 'download',
    title: song.title,
    detail: 'Waiting to download',
    state: 'waiting',
    progress: null,
    action: { label: 'Cancel', run: () => cancel() },
  });
  const cancel = () => {
    controller.abort();
    mark(song.id, null);
    removeActivity(activity);
  };
  mark(song.id, { phase: 'waiting', fraction: 0 });

  const download = async () => {
    if (controller.signal.aborted) return null;
    let shown = -1;
    const report = (fraction: number) => {
      const percent = Math.round(fraction * 100);
      if (percent === shown || controller.signal.aborted) return;
      shown = percent;
      mark(song.id, { phase: 'downloading', fraction: percent / 100 });
      updateActivity(activity, { state: 'running', detail: `Downloading ${percent}%`, progress: percent / 100 });
    };
    report(0);
    return downloadSong(song, report, controller.signal);
  };

  void (async () => {
    try {
      // The lock covers the transfer only; the next one need not wait for charting.
      const file = await oneAtATime(download);
      if (!file) return;
      if (destination === 'game') {
        mark(song.id, { phase: 'adding', fraction: 1 });
        // The import shows its own row from here.
        removeActivity(activity);
        await importFile(file);
      } else {
        updateActivity(activity, { detail: 'Saves when your run pauses', progress: 1, action: undefined });
        // A browser download prompt would cover the highway.
        await whenNotPlaying();
        saveToDevice(file);
        updateActivity(activity, { state: 'done', detail: 'Saved to your downloads', progress: null });
      }
      mark(song.id, null);
    } catch (err) {
      if (controller.signal.aborted) return;
      mark(song.id, null);
      updateActivity(activity, { state: 'error', detail: (err as Error).message, progress: null, action: undefined });
    }
  })();
}
