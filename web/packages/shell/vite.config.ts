import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` serves the shell with hot reload and forwards the API, the
// session sockets and the login pages to a running WebDE server
// (WEBDE_DEV_TARGET, default 127.0.0.1:8080). Use a WebDE of your own on a
// spare port for development (see docs/SHELLS.md).
const target = (globalThis as any).process?.env?.WEBDE_DEV_TARGET || '127.0.0.1:8080';

/** What's in our own code under somebody else's licence, which is in a comment
 * there (the build takes those out). */
const NOTICES = { 'AMD FidelityFX Super Resolution 1': '@webde/client/enlarge.js' };

/** Writes `licences.txt`: the licences of the packages in the page. WebDE adds
 * it to those of its own libraries (`webde --licences`, Settings → About). */
export function licences(): Plugin {
  return {
    name: 'licences',
    generateBundle(_, bundle) {
      const folders = new Set<string>();
      for (const chunk of Object.values(bundle)) {
        for (const id of chunk.type === 'chunk' ? chunk.moduleIds : []) {
          const m = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id);
          if (m) folders.add(m[1]);
        }
      }
      const parts = [...folders].sort().map((folder) => {
        const about = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
        const file = readdirSync(folder).find((f) => /^(licen[sc]e|copying)/i.test(f));
        if (!file) this.error(`${about.name} comes without the text of its licence (${about.license})`);
        return `${about.name} ${about.version}:\n\n${readFileSync(join(folder, file), 'utf8').trim()}\n`;
      });
      for (const [what, path] of Object.entries(NOTICES)) {
        const file = createRequire(import.meta.url).resolve(path);
        const notice = /^\/\/ +Copyright[^]*?IN THE SOFTWARE\.$/m.exec(readFileSync(file, 'utf8'));
        if (!notice) this.error(`${path} has no notice`);
        parts.push(`${what}:\n\n${notice[0].replace(/^\/\/ */gm, '')}\n`);
      }
      const rule = `\n${'-'.repeat(80)}\n`;
      this.emitFile({ type: 'asset', fileName: 'licences.txt', source: `Libraries in WebDE’s page\n${rule}${parts.join(rule)}` });
    },
  };
}

export default defineConfig({
  plugins: [react(), licences()],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1024 },
  // (Bundled in advance, as the dev server does with packages, it couldn't find its worker.)
  optimizeDeps: { exclude: ['@webde/client'] },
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
