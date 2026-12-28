import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** Install metadata goes only into builds that are really hosted; the preview has no files beside it. */
const installable = (): Plugin => ({
  name: 'installable',
  transformIndexHtml: () =>
    [['manifest', './manifest.webmanifest'], ['apple-touch-icon', './apple-touch-icon.png']].map(([rel, href]) => ({ tag: 'link', attrs: { rel: rel!, href: href! }, injectTo: 'head' as const })),
});

export default defineConfig(({ mode }) => ({
  // The app is one self-contained HTML file. The files from public/ only add installing and offline use.
  plugins: [viteSingleFile(), ...(mode === 'preview' ? [] : [installable()])],
  publicDir: mode === 'preview' ? false : 'public',
  worker: { format: 'iife' },
  build: { target: 'es2022', outDir: mode === 'production' ? 'dist' : `dist-${mode}`, chunkSizeWarningLimit: 4000, assetsInlineLimit: 1e8 },
  test: { include: ['test/**/*.test.ts'] },
}) as never);
