import { defineConfig } from 'vite';

export default defineConfig(({ isSsrBuild }) => ({
  // `npm run dev` serves the frontend with hot reload; the service must also be running.
  server: { proxy: { '/api': 'http://127.0.0.1:8424' } },
  build: isSsrBuild ? { emptyOutDir: true, copyPublicDir: false } : { outDir: 'dist/client', emptyOutDir: true },
}));
