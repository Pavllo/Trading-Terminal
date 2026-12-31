import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// The Pine runtime is an optional extra with its own licence. "npm run pine" installs it and builds again.
const pine = existsSync(here('./node_modules/pinets')) && existsSync(here('./node_modules/@luxalgo/vela-pinets')) && !process.env.PULSE_NO_PINE;

export default defineConfig(({ isSsrBuild }) => ({
  ssr: { noExternal: true }, // the built service runs without node_modules
  resolve: { alias: { 'pulse-pine': here(pine ? './src/pine-engine.ts' : './src/pine-none.ts') } },
  // `npm run dev` serves the frontend with hot reload; the service must also be running.
  server: { proxy: { '/api': 'http://127.0.0.1:8424' } },
  build: isSsrBuild ? { emptyOutDir: true, copyPublicDir: false } : { outDir: 'dist/client', emptyOutDir: true, chunkSizeWarningLimit: 6000 },
}));
