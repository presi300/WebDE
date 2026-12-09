// Builds the shell into dist/, for WebDE's `--shell-dir`.
import { defineConfig } from 'vite';

export default defineConfig({
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
