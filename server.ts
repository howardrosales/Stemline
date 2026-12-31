/**
 * Stemline web server: serves the game and the shared song library.
 * `npm run dev` uses Vite middleware; `npm run build && npm start` serves dist/.
 */
import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { Readable } from 'node:stream';
import { connectLibraryDb } from './server/library/db';
import { createLibraryHandler } from './server/library/handler';
import type { LibraryErrorBody } from './src/model/library';

const connection = connectLibraryDb();
const handleLibrary = connection ? createLibraryHandler(connection) : null;

const app = express();
app.disable('x-powered-by');

app.use('/api/library', async (req, res) => {
  if (!handleLibrary) {
    res.status(503).json({ error: 'The library is not set up yet (no database connected).' } satisfies LibraryErrorBody);
    return;
  }
  try {
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(key, value);
    }
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const request = new Request(`http://localhost${req.originalUrl}`, {
      method: req.method,
      headers,
      ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
    } as RequestInit);

    const response = await handleLibrary(request);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (!response.body) {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } catch (error) {
    console.error('[library]', error);
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong in the library.' } satisfies LibraryErrorBody);
    else res.destroy();
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

function isServerBundle(urlPath: string): boolean {
  try {
    const file = path.posix.basename(path.posix.normalize(decodeURIComponent(urlPath)));
    return file.toLowerCase().startsWith('server.cjs');
  } catch {
    return true; // not a readable path, so nothing to serve
  }
}

async function start() {
  if (process.env.NODE_ENV !== 'production' && !process.argv[1]?.endsWith('server.cjs')) {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const dist = path.resolve(process.cwd(), 'dist');
    // The bundled server sits in dist/ too; never hand it out.
    // Judged on the file the path resolves to: /%73erver.cjs and //server.cjs are it too.
    app.use((req, res, next) => (isServerBundle(req.path) ? res.sendStatus(404) : next()));
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => console.log(`Stemline running on port ${port}`));
}

void start();
