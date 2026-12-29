/** Browser side of the shared song library. */

export interface LibrarySong {
  id: string;
  title: string;
  duration: number;
  bpm: number;
  stemCount: number;
  sizeBytes: number;
  downloads: number;
  createdAt: string;
  hidden: boolean;
  reports?: number;
}

export interface LibraryListing {
  songs: LibrarySong[];
  usedBytes: number;
  capBytes: number;
  maxSongBytes: number;
  uploadsEnabled: boolean;
  isOwner: boolean;
}

export class LibraryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly codeRequired = false,
    readonly ownerKeyRejected = false
  ) {
    super(message);
  }
}

const CODE_KEY = 'stemline-library-code';
const OWNER_KEY = 'stemline-owner-key';

function read(storage: () => Storage, key: string): string {
  try {
    return storage().getItem(key) ?? '';
  } catch {
    return '';
  }
}

function write(storage: () => Storage, key: string, value: string): void {
  try {
    if (value) storage().setItem(key, value);
    else storage().removeItem(key);
  } catch {
    // Private mode: the value just has to be typed again next time.
  }
}

export const setLibraryCode = (code: string) => write(() => localStorage, CODE_KEY, code.trim());
/** The owner key only lasts for this tab. */
export const setOwnerKey = (key: string) => write(() => sessionStorage, OWNER_KEY, key.trim());

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const code = read(() => localStorage, CODE_KEY);
  const key = read(() => sessionStorage, OWNER_KEY);
  if (code) headers.set('x-library-code', encodeURIComponent(code));
  if (key) headers.set('x-admin-key', encodeURIComponent(key));

  let response: Response;
  try {
    response = await fetch(`/api/library${path}`, { ...init, headers });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new LibraryError('Cannot reach the library. Check your connection.', 0);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      codeRequired?: boolean;
      ownerKeyRejected?: boolean;
    } | null;
    throw new LibraryError(
      body?.error ?? 'The library is not available here.',
      response.status,
      body?.codeRequired,
      body?.ownerKeyRejected
    );
  }
  return response;
}

export async function fetchLibrary(): Promise<LibraryListing> {
  const response = await call('');
  if (!response.headers.get('content-type')?.includes('application/json')) {
    // A static-only host answers every path with the game's HTML.
    throw new LibraryError('The library server is not running on this site.', 503);
  }
  return response.json();
}

function untilVisible(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const check = () => {
      if (document.hidden && !signal.aborted) return;
      document.removeEventListener('visibilitychange', check);
      signal.removeEventListener('abort', check);
      resolve();
    };
    document.addEventListener('visibilitychange', check);
    signal.addEventListener('abort', check);
  });
}

export async function uploadSong(
  title: string,
  bundle: Blob,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
): Promise<void> {
  const start = await call('/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, size: bundle.size, rightsConfirmed: true }),
    signal,
  });
  const { id, token, chunkBytes } = (await start.json()) as {
    id: string;
    token: string;
    chunkBytes: number;
  };
  const count = Math.ceil(bundle.size / chunkBytes);
  for (let index = 0; index < count; index++) {
    const chunk = bundle.slice(index * chunkBytes, (index + 1) * chunkBytes);
    // Phone connections drop; one failed piece should not restart the whole song.
    for (let attempt = 1; ; attempt++) {
      try {
        await call(`/uploads/${id}/chunks/${index}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream', 'x-upload-token': token },
          body: chunk,
          signal,
        });
        break;
      } catch (error) {
        const retryable = error instanceof LibraryError && (error.status === 0 || error.status >= 500);
        // Phones cut the network of a page in the background. Wait for the player
        // to come back instead of using up the attempts.
        if (retryable && typeof document !== 'undefined' && document.hidden && !signal.aborted) {
          await untilVisible(signal);
          attempt -= 1;
          continue;
        }
        if (!retryable || attempt >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
      }
    }
    onProgress((index + 1) / count);
  }
  await call(`/uploads/${id}/complete`, { method: 'POST', headers: { 'x-upload-token': token }, signal });
}

export async function downloadSong(
  song: LibrarySong,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal
): Promise<File> {
  const response = await call(`/${song.id}/download`, { signal });
  // Received pieces are folded into Blobs as they arrive, so the final File is
  // assembled without one long copy.
  const parts: Blob[] = [];
  let pending: BlobPart[] = [];
  let pendingBytes = 0;
  let received = 0;
  const reader = response.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending.push(value as Uint8Array<ArrayBuffer>);
    pendingBytes += value.byteLength;
    received += value.byteLength;
    if (pendingBytes >= 4 * 1024 * 1024) {
      parts.push(new Blob(pending));
      pending = [];
      pendingBytes = 0;
    }
    onProgress(Math.min(1, received / song.sizeBytes));
  }
  if (received !== song.sizeBytes) throw new LibraryError('Download was cut off. Try again.', 0);
  const safeName = song.title.replace(/[\\/:*?"<>|]+/g, '_');
  if (pending.length) parts.push(new Blob(pending));
  return new File(parts, `${safeName}.zip`, { type: 'application/zip' });
}

export function saveToDevice(file: File): void {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const reportSong = (id: string) => call(`/${id}/report`, { method: 'POST' });
export const removeSong = (id: string) => call(`/${id}`, { method: 'DELETE' });
export const restoreSong = (id: string) => call(`/${id}/restore`, { method: 'POST' });
