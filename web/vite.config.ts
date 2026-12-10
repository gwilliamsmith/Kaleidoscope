import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  // './' so the built site works from any path (e.g. GitHub Pages under /Kaleidoscope/).
  base: './',
  resolve: {
    alias: {
      '@kaleidoscope/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  server: { fs: { allow: ['..'] } },
});
