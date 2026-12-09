import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the client with hot reload and forwards the API and
// session sockets to a running WebDE server (WEBDE_DEV_TARGET, default
// 127.0.0.1:8080).
const target = (globalThis as any).process?.env?.WEBDE_DEV_TARGET || '127.0.0.1:8080';

export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1024 },
  server: {
    proxy: {
      '/api': `http://${target}`,
      '/s/': { target: `ws://${target}`, ws: true },
    },
  },
});
