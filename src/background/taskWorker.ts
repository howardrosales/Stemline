import { prepareSong } from '../audio/prepareSong';
import { buildShareZip } from '../library/shareBundle';
import type { TaskRequest } from './tasks';

const scope = self as unknown as {
  postMessage(m: unknown): void;
  onmessage: ((e: MessageEvent<TaskRequest>) => void) | null;
};

scope.onmessage = async ({ data }) => {
  try {
    const result =
      data.kind === 'prepare' ? prepareSong(data.input) : await buildShareZip(data.entry, data.title);
    scope.postMessage({ result });
  } catch (err) {
    scope.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};

scope.postMessage({ ready: true });
