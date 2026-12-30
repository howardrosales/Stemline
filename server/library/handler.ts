/**
 * The whole song library API as one `Request -> Response` function, so it runs the
 * same under Express (AI Studio / Cloud Run) or any other Node server.
 *
 * Song files live in the database in small chunks. That survives republishing and
 * restarts (the container's disk does not), and keeps every request well under
 * Cloud Run's 32 MB limit.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { LibraryErrorBody, LibraryListing, LibrarySong, UploadTicket } from '../../src/model/library';
import { libraryChunks, librarySongs, SCHEMA_SQL } from './schema';
import { BundleError, ReadRange, validateBundle } from './validate';

export const CHUNK_BYTES = 4 * 1024 * 1024;
const REPORTS_TO_HIDE = 3;
const STALE_UPLOAD_MS = 60 * 60 * 1000;
/** The only JSON the library takes is a title and a size. */
const MAX_JSON_BYTES = 16 * 1024;

export interface LibraryOptions {
  db: NodePgDatabase<Record<string, unknown>>;
  /** Creates the tables. Defaults to running the statements through `db`. */
  ensureSchema?: () => Promise<void>;
  env?: Record<string, string | undefined>;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Omit<LibraryErrorBody, 'error'> = {}
  ) {
    super(message);
  }
}

/**
 * Reads at most `limit` bytes. A chunked request carries no content-length, so the
 * size has to be counted as it arrives. The stream is left uncancelled on purpose:
 * cancelling drops the connection before the caller can read the error.
 */
async function readBody(req: Request, limit: number, tooLarge: string): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = req.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) throw new HttpError(413, tooLarge);
    parts.push(value);
  }
  return Buffer.concat(parts);
}

function safeEqual(a: string, b: string): boolean {
  const hash = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(hash(a), hash(b));
}

/** Per-instance memory is enough: the free tier runs at most one instance. */
const hits = new Map<string, number[]>();
function recentHits(key: string, windowMs: number): number[] {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear();
  return list;
}

function clientAddress(req: Request): string {
  // Cloud Run appends the real caller last; earlier values can be faked.
  return req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || 'local';
}

export function createLibraryHandler({ db, ensureSchema, env = process.env }: LibraryOptions) {
  const maxSongBytes = 60 * 1024 * 1024;
  const capBytes = 500 * 1024 * 1024;

  let schemaReady: Promise<void> | null = null;
  const ready = () => {
    schemaReady ??= (
      ensureSchema ??
      (async () => {
        for (const statement of SCHEMA_SQL) await db.execute(sql.raw(statement));
      })
    )().catch((error) => {
      schemaReady = null; // a sleeping database gets another chance on the next request
      throw error;
    });
    return schemaReady;
  };

  function access(req: Request) {
    const ip = clientAddress(req);
    const code = env.LIBRARY_CODE?.trim();
    const adminKey = env.ADMIN_KEY?.trim();
    const givenCode = decodeHeader(req.headers.get('x-library-code'));
    const givenKey = decodeHeader(req.headers.get('x-admin-key'));
    const failures = recentHits(`fail:${ip}`, 10 * 60 * 1000);
    if (failures.length >= 20) throw new HttpError(429, 'Too many wrong codes. Try again in a few minutes.');

    const isOwner = Boolean(adminKey && givenKey && safeEqual(givenKey, adminKey));
    if (givenKey && !isOwner) {
      failures.push(Date.now());
      throw new HttpError(403, 'Wrong owner key.', { ownerKeyRejected: true });
    }
    const allowed = isOwner || !code || safeEqual(givenCode, code);
    if (!allowed) {
      if (givenCode) failures.push(Date.now());
      throw new HttpError(401, givenCode ? 'Wrong library code.' : 'This library needs a code.', {
        codeRequired: true,
      });
    }
    return { ip, isOwner };
  }

  function decodeHeader(value: string | null): string {
    try {
      return decodeURIComponent(value ?? '').trim();
    } catch {
      return '';
    }
  }

  async function usedBytes(): Promise<number> {
    const [row] = await db
      .select({ total: sql<string>`coalesce(sum(${librarySongs.sizeBytes}), 0)` })
      .from(librarySongs);
    return Number(row.total);
  }

  async function findSong(id: string) {
    const [song] = await db.select().from(librarySongs).where(eq(librarySongs.id, id));
    if (!song) throw new HttpError(404, 'That song is no longer in the library.');
    return song;
  }

  const readChunk = async (songId: string, idx: number): Promise<Buffer> => {
    const [row] = await db
      .select({ data: libraryChunks.data })
      .from(libraryChunks)
      .where(and(eq(libraryChunks.songId, songId), eq(libraryChunks.idx, idx)));
    if (!row) throw new HttpError(409, 'Part of the file is missing. Please upload it again.');
    return row.data;
  };

  const rangeReader = (songId: string): ReadRange => {
    let cached: { idx: number; data: Buffer } | null = null;
    return async (start, end) => {
      const parts: Buffer[] = [];
      for (let idx = Math.floor(start / CHUNK_BYTES); idx * CHUNK_BYTES < end; idx++) {
        if (cached?.idx !== idx) cached = { idx, data: await readChunk(songId, idx) };
        const base = idx * CHUNK_BYTES;
        parts.push(cached.data.subarray(Math.max(0, start - base), Math.min(cached.data.length, end - base)));
      }
      return Buffer.concat(parts);
    };
  };

  async function list(isOwner: boolean) {
    const rows = await db
      .select()
      .from(librarySongs)
      .where(eq(librarySongs.status, 'ready'))
      .orderBy(desc(librarySongs.createdAt))
      .limit(500);
    const songs = rows
      .map((row): LibrarySong => {
        const reports = row.reporters ? row.reporters.split(',').length : 0;
        return {
          id: row.id,
          title: row.title,
          duration: row.duration,
          bpm: row.bpm,
          stemCount: row.stemCount,
          sizeBytes: row.sizeBytes,
          downloads: row.downloads,
          createdAt: row.createdAt.toISOString(),
          hidden: reports >= REPORTS_TO_HIDE,
          reports: isOwner ? reports : undefined, // undefined is left out of the JSON
        };
      })
      .filter((song) => isOwner || !song.hidden);
    const listing: LibraryListing = {
      songs,
      usedBytes: await usedBytes(),
      capBytes,
      maxSongBytes,
      isOwner,
    };
    return json(listing);
  }

  async function startUpload(req: Request, ip: string, isOwner: boolean) {
    const uploads = recentHits(`upload:${ip}`, 60 * 60 * 1000);
    if (!isOwner && uploads.length >= 10) throw new HttpError(429, 'Upload limit reached. Try again in an hour.');

    const text = (await readBody(req, MAX_JSON_BYTES, 'Request too large.')).toString('utf8');
    let body: { title?: unknown; size?: unknown; rightsConfirmed?: unknown } | null = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Treated like a missing title below.
    }
    const title = typeof body?.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : '';
    const size = Number(body?.size);
    if (!title || title.length > 80) throw new HttpError(400, 'Give the song a name (up to 80 characters).');
    if (body?.rightsConfirmed !== true) throw new HttpError(400, 'Please confirm you may share this song.');
    if (!Number.isInteger(size) || size < 100) throw new HttpError(400, 'Invalid file size.');
    if (size > maxSongBytes) {
      throw new HttpError(413, `Songs are limited to ${Math.round(maxSongBytes / 1048576)} MB. Use MP3 stems.`);
    }

    // Abandoned uploads would otherwise hold space forever.
    await db
      .delete(librarySongs)
      .where(
        and(eq(librarySongs.status, 'uploading'), lt(librarySongs.createdAt, new Date(Date.now() - STALE_UPLOAD_MS)))
      );
    const [clash] = await db
      .select({ id: librarySongs.id })
      .from(librarySongs)
      .where(and(eq(librarySongs.status, 'ready'), sql`lower(${librarySongs.title}) = lower(${title})`));
    if (clash) throw new HttpError(409, 'A song with that name is already in the library.');

    const id = randomUUID();
    const token = randomUUID();
    // Lock so that two uploads at once cannot both squeeze past the cap.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(778201)`);
      const [row] = await tx
        .select({ total: sql<string>`coalesce(sum(${librarySongs.sizeBytes}), 0)` })
        .from(librarySongs);
      if (Number(row.total) + size > capBytes) {
        throw new HttpError(507, 'The library is full. The owner needs to remove a song first.');
      }
      await tx.insert(librarySongs).values({
        id,
        title,
        duration: 0,
        bpm: 0,
        stemCount: 0,
        sizeBytes: size,
        uploadToken: token,
      });
    });
    uploads.push(Date.now());
    const ticket: UploadTicket = { id, token, chunkBytes: CHUNK_BYTES };
    return json(ticket, 201);
  }

  async function uploadTarget(req: Request, id: string) {
    const song = await findSong(id);
    if (song.status !== 'uploading' || !safeEqual(req.headers.get('x-upload-token') ?? '', song.uploadToken)) {
      throw new HttpError(403, 'This upload is no longer valid.');
    }
    return song;
  }

  async function putChunk(req: Request, id: string, idx: number) {
    const song = await uploadTarget(req, id);
    const count = Math.ceil(song.sizeBytes / CHUNK_BYTES);
    const expected = idx === count - 1 ? song.sizeBytes - idx * CHUNK_BYTES : CHUNK_BYTES;
    if (!Number.isInteger(idx) || idx < 0 || idx >= count) throw new HttpError(400, 'Unexpected chunk.');
    if (Number(req.headers.get('content-length') ?? 0) > expected) throw new HttpError(413, 'Chunk too large.');
    const data = await readBody(req, expected, 'Chunk too large.');
    if (data.length !== expected) throw new HttpError(400, 'Chunk arrived incomplete.');
    await db
      .insert(libraryChunks)
      .values({ songId: id, idx, data })
      .onConflictDoUpdate({ target: [libraryChunks.songId, libraryChunks.idx], set: { data } });
    return json({ ok: true });
  }

  async function complete(req: Request, id: string) {
    const song = await uploadTarget(req, id);
    try {
      const read = rangeReader(id);
      const info = await validateBundle(song.sizeBytes, read);
      const hash = createHash('sha256');
      for (const range of info.audioRanges) {
        for (let at = range.start; at < range.end; at += CHUNK_BYTES) {
          hash.update(await read(at, Math.min(range.end, at + CHUNK_BYTES)));
        }
      }
      const audioHash = hash.digest('hex');
      const [same] = await db
        .select({ title: librarySongs.title })
        .from(librarySongs)
        .where(and(eq(librarySongs.status, 'ready'), eq(librarySongs.audioHash, audioHash)));
      if (same) throw new HttpError(409, `This audio is already in the library as “${same.title}”.`);
      await db
        .update(librarySongs)
        .set({ status: 'ready', duration: info.duration, bpm: info.bpm, stemCount: info.stemCount, audioHash })
        .where(eq(librarySongs.id, id));
      return json({ ok: true, id });
    } catch (error) {
      await db.delete(librarySongs).where(eq(librarySongs.id, id));
      if (error instanceof BundleError) throw new HttpError(422, error.message);
      throw error;
    }
  }

  async function download(id: string, isOwner: boolean) {
    const song = await findSong(id);
    const hidden = song.reporters.split(',').filter(Boolean).length >= REPORTS_TO_HIDE;
    if (song.status !== 'ready' || (hidden && !isOwner)) throw new HttpError(404, 'That song is not available.');
    await db
      .update(librarySongs)
      .set({ downloads: sql`${librarySongs.downloads} + 1` })
      .where(eq(librarySongs.id, id));

    const count = Math.ceil(song.sizeBytes / CHUNK_BYTES);
    let next = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (next >= count) return controller.close();
          controller.enqueue(new Uint8Array(await readChunk(id, next++)));
        } catch (error) {
          controller.error(error);
        }
      },
    });
    // No Content-Length: a streamed response is not subject to Cloud Run's 32 MB cap.
    return new Response(body, {
      headers: {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="stemline-song.zip"; filename*=UTF-8''${encodeURIComponent(song.title).replace(/'/g, '%27')}.zip`,
        'x-bundle-size': String(song.sizeBytes),
        'cache-control': 'no-store',
      },
    });
  }

  async function report(id: string, ip: string) {
    const song = await findSong(id);
    const who = createHash('sha256').update(`stemline:${ip}`).digest('hex').slice(0, 12);
    const reporters = new Set(song.reporters.split(',').filter(Boolean));
    if (reporters.size < 20) reporters.add(who);
    await db
      .update(librarySongs)
      .set({ reporters: [...reporters].join(',') })
      .where(eq(librarySongs.id, id));
    return json({ ok: true });
  }

  return async function handleLibrary(req: Request): Promise<Response> {
    try {
      const path = new URL(req.url).pathname.replace(/^.*\/api\/library/, '');
      const parts = path.split('/').filter(Boolean);
      const { ip, isOwner } = access(req);
      try {
        await ready();
      } catch (error) {
        console.error('[library] database unavailable:', error);
        throw new HttpError(503, 'The library database is not reachable yet. Try again in a moment.');
      }
      const method = req.method;
      const [a, b, c, d] = parts;

      if (!a && method === 'GET') return await list(isOwner);
      if (a === 'uploads') {
        if (!b && method === 'POST') return await startUpload(req, ip, isOwner);
        if (b && c === 'chunks' && d && method === 'PUT') return await putChunk(req, b, Number(d));
        if (b && c === 'complete' && method === 'POST') return await complete(req, b);
      } else if (a) {
        if (b === 'download' && method === 'GET') return await download(a, isOwner);
        if (b === 'report' && method === 'POST') return await report(a, ip);
        if ((b === 'restore' && method === 'POST') || (!b && method === 'DELETE')) {
          if (!isOwner) throw new HttpError(403, 'Only the owner can do that.');
          await findSong(a);
          if (b === 'restore') {
            await db.update(librarySongs).set({ reporters: '' }).where(eq(librarySongs.id, a));
          } else {
            await db.delete(librarySongs).where(eq(librarySongs.id, a));
          }
          return json({ ok: true });
        }
      }
      throw new HttpError(404, 'Unknown library route.');
    } catch (error) {
      if (error instanceof HttpError) {
        const body: LibraryErrorBody = { error: error.message, ...error.extra };
        return json(body, error.status);
      }
      console.error('[library]', error);
      return json({ error: 'Something went wrong in the library.' } satisfies LibraryErrorBody, 500);
    }
  };
}
