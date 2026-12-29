import { chartSongFromAudio, SongChartInput } from './index';

const scope = self as unknown as { postMessage(m: unknown): void; onmessage: ((e: MessageEvent<SongChartInput>) => void) | null };

scope.onmessage = (e) => {
  try {
    scope.postMessage({ result: chartSongFromAudio(e.data) });
  } catch (err) {
    scope.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};

// The page waits for this before handing the audio over (see background/workerJob.ts).
scope.postMessage({ ready: true });
