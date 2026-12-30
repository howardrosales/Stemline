import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';
import {kaggleDownloads} from './vite.kaggle.ts';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      kaggleDownloads(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      ((): Plugin => {
        let skipWs = false;
        return {
          name: 'disable-unattached-middleware-hmr',
          apply: 'serve',
          config(cfg) {
            const hmr = cfg.server?.hmr;
            const hasAttachedServer =
              typeof hmr === 'object' && hmr !== null && 'server' in hmr && Boolean(hmr.server);
            if (cfg.server?.middlewareMode && !hasAttachedServer) {
              return {server: {hmr: false, ws: false}};
            }
            return undefined;
          },
          configResolved(resolved) {
            skipWs = resolved.server?.hmr === false || resolved.server?.ws === false;
          },
          transform(code, id) {
            if (!skipWs || !id.includes('vite/dist/client/client.mjs')) return null;
            const connectCall = 'transport.connect(createHMRHandler(handleMessage));';
            if (!code.includes(connectCall)) return null;
            return {
              code: code.replace(connectCall, '/* HMR WebSocket disabled */'),
              map: null,
            };
          },
        };
      })(),
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
