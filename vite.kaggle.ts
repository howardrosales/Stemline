/**
 * Publishes `kaggle/` (the only copy in the repo) at `/kaggle/*`, where players
 * download it: served straight from disk in dev, written into `dist/` on build.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

export const KAGGLE_DOWNLOADS = ['stemline_kaggle.py', 'stemline_kaggle.ipynb'];

const read = (name: string) => fs.readFileSync(path.resolve(import.meta.dirname, 'kaggle', name));

export function kaggleDownloads(): Plugin {
  return {
    name: 'stemline-kaggle-downloads',
    configureServer(server) {
      server.middlewares.use('/kaggle', (req, res, next) => {
        const url = req.url?.split('?')[0];
        const name = KAGGLE_DOWNLOADS.find((file) => url === `/${file}`);
        if (!name) return next();
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.setHeader('cache-control', 'no-cache');
        res.end(read(name));
      });
    },
    generateBundle() {
      for (const name of KAGGLE_DOWNLOADS) {
        this.emitFile({ type: 'asset', fileName: `kaggle/${name}`, source: read(name) });
      }
    },
  };
}
