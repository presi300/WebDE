// `npm run build` builds the shell into dist/, for WebDE's `--shell-dir`.
// `npm run dev` serves it with hot reload, forwarding the API, the session
// sockets and the login pages to a WebDE of your own on a spare port
// (WEBDE_DEV_TARGET, default 127.0.0.1:8080; see docs/SHELLS.md).
import { defineConfig } from 'vite';

const target = (globalThis as any).process?.env?.WEBDE_DEV_TARGET || '127.0.0.1:8080';

export default defineConfig({
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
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
