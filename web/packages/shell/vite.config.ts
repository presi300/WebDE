import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the shell with hot reload and forwards the API, the
// session sockets and the login pages to a running WebDE server
// (WEBDE_DEV_TARGET, default 127.0.0.1:8080). Use a WebDE of your own on a
// spare port for development (see docs/SHELLS.md).
const target = (globalThis as any).process?.env?.WEBDE_DEV_TARGET || '127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1024 },
  server: {
    proxy: {
      // The browser's Host is kept: WebDE checks that changes come from
      // the page's own origin (a plain string target would rewrite it).
      '/api': { target: `http://${target}`, changeOrigin: false },
      '/login': { target: `http://${target}`, changeOrigin: false },
      '/handoff': { target: `http://${target}`, changeOrigin: false },
      '/s/': { target: `ws://${target}`, ws: true },
    },
  },
});
