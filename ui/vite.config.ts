import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const KLIN = resolve(import.meta.dirname, '..');
const target = `http://localhost:${process.env.KLIN_PORT ?? 4800}`;
const proxy = Object.fromEntries(['/api', '/kineto/api', '/art', '/shot', '/media', '/char-file', '/char-review', '/audio-file', '/style-ref', '/feel-file', '/klin-feel.js'].map((p) => [p, target]));

// `bun run dev` serves the UI with hot reload against a running Klin server; the server serves ui/dist itself.
export default defineConfig({
  root: resolve(KLIN, 'ui'),
  build: { outDir: resolve(KLIN, 'ui/dist'), emptyOutDir: true, chunkSizeWarningLimit: 2000 },
  server: { port: 4801, proxy, fs: { allow: [KLIN] } },
});
