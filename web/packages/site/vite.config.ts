// Builds WebDE's website: the default shell, from its source, with a stand-in for the server
// (src/server.ts), the site's pages as windows (src/pages.tsx), and a plain version of them in
// index.html (src/plain.tsx). The few places of the shell that need to know they're on the site
// are replaced here, as it's built. A replacement that no longer matches fails the build.
//
// WEBDE_SITE_URL: where the site will be, with a / at the end. Link previews need it for their picture.

import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { BookOpen, Download, Gamepad2, GitBranch, House, Settings, Smartphone, TabletSmartphone } from 'lucide-react';
import { licences } from '../shell/vite.config';

const here = (path: string) => new URL(path, import.meta.url).pathname;
const SHELL = '/web/packages/shell/src/', CLIENT = '/web/packages/client/src/';
/** The project's own compose.yaml, without its comments: the site says what matters, the guide the rest. */
const compose = readFileSync(here('../../../contrib/docker/compose.yaml'), 'utf8').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n').trim();
const define = { WEBDE_COMPOSE: JSON.stringify(compose) };

/** By file: what's replaced, and with what. */
const swaps: Record<string, [string, string][]> = {
  [`${SHELL}components/WebApps.tsx`]: [
    ["import { lazy, Suspense, type ComponentType } from 'react';", `import { lazy, Suspense, type ComponentType } from 'react';\nimport { onlyInWebDE } from '${here('src/pages.tsx')}';`],
    ['export function openSettings(section?: string, setting?: string) {', "export function openSettings(section?: string, setting?: string) {\n  if (section === 'sessions' || setting?.startsWith('stream')) { onlyInWebDE('These settings are'); return; }"],
    ['export function openMonitor(resource?: string) {', "export function openMonitor(resource?: string) {\n  if (!resource || resource) { onlyInWebDE('The system monitor is'); return; }"],
    // Never opened here, so left out.
    ["lazy(() => import('./monitor/Monitor'))", '(_: object) => null'],
    ["lazy(() => import('./chat/Chat'))", '(_: object) => null'],
  ],
  // Only the settings that mean something without a server.
  [`${SHELL}components/settings/Settings.tsx`]: [
    ['SETTINGS.filter((d) => ', "SETTINGS.filter((d) => ['appearance', 'fonts', 'desktop', 'shortcuts'].includes(d.section) && !['Apps', 'Login screen', 'Screensaver'].includes(d.group ?? '') && ("],
    ['!d.when || d.when(env)),', '!d.when || d.when(env))),'],
    ['These settings are the same in every browser, except those marked “This browser”.', 'This website keeps your choices in this browser.'],
    ["const EVERY_BROWSER = 'These settings are the same in every browser.'", "const EVERY_BROWSER = 'This website keeps your choices in this browser.'"],
  ],
  // No service worker: it keeps the files of a WebDE.
  [`${SHELL}main.tsx`]: [['\nkeepShellFiles();', '']],
  [`${CLIENT}api.ts`]: [['export const iconUrl = (name: string, size?: number) => {', 'export const iconUrl = (name: string, size?: number) => {\n  return (globalThis as any).siteIcon(name);']],
};

function swapped(): Plugin {
  const left = new Set(Object.keys(swaps));
  return {
    name: 'site-swaps',
    enforce: 'pre',
    transform(code, id) {
      const file = Object.keys(swaps).find((f) => id.split('?')[0].endsWith(f));
      if (!file) return null;
      for (const [from, to] of swaps[file]) {
        if (code.split(from).length !== 2) this.error(`${file} changed: “${from}” isn't in it once (web/packages/site/vite.config.ts replaces it)`);
        code = code.replace(from, () => to);
      }
      left.delete(file);
      return code;
    },
    buildEnd(e) { if (!e && left.size) this.error(`not in the build: ${[...left].join(', ')}`); },
  };
}

/** The icons of the site's apps, as the insides of an SVG. */
function icons(): Plugin {
  const all = { house: House, tablet: TabletSmartphone, gamepad: Gamepad2, phone: Smartphone, download: Download, book: BookOpen, git: GitBranch, settings: Settings };
  const svg = (I: typeof House) => renderToStaticMarkup(createElement(I, { size: 24, strokeWidth: 1.8 })).replace(/^<svg[^>]*>|<\/svg>$/g, '');
  return {
    name: 'site-icons',
    resolveId: (id) => (id === 'virtual:icons' ? '\0icons' : null),
    load: (id) => (id === '\0icons' ? `export default ${JSON.stringify(Object.fromEntries(Object.entries(all).map(([name, icon]) => [name, svg(icon)])))}` : null),
  };
}

/** The plain version, drawn in Node. */
async function drawPlain(): Promise<string> {
  const vite = await createServer({
    configFile: false, root: here('.'), define, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
    plugins: [icons(), react()],
    resolve: { alias: [{ find: /^@webde\/client$/, replacement: here('src/plain-client.ts') }] },
    ssr: { noExternal: [/^@webde\//] },
  });
  try { return (await vite.ssrLoadModule('/src/plain.tsx')).plain(); } finally { await vite.close(); }
}

/** index.html with the plain version in it, and what link previews and the script tag need. */
function page(): Plugin {
  const at = process.env.WEBDE_SITE_URL;
  return {
    name: 'site-page',
    transformIndexHtml: { order: 'post', handler: async (html) => {
      const put = (from: string, to: string) => {
        if (!html.includes(from)) throw new Error(`index.html has no ${from}`);
        html = html.replace(from, () => to);
      };
      put('<main id="plain"></main>', `<main id="plain">${await drawPlain()}</main>`);
      if (at) put('<meta property="og:type"', `<link rel="canonical" href="${at}">\n  <meta property="og:url" content="${at}">\n  <meta property="og:image" content="${at}img/preview.jpg">\n  <meta name="twitter:card" content="summary_large_image">\n  <meta property="og:type"`);
      // A plain script and stylesheet: they also work in a page without an origin of its own (a
      // sandboxed frame, a file). If the script can't be had, the plain version is shown.
      return html.replace('type="module" crossorigin', 'defer onerror="delete document.documentElement.dataset.desktop"').replace('stylesheet" crossorigin', 'stylesheet"');
    } },
  };
}

export default defineConfig({
  base: './',
  define,
  plugins: [swapped(), icons(), react(), licences(), page()],
  optimizeDeps: { exclude: ['@webde/client'] },
  build: {
    target: 'es2022', outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1400, modulePreload: false, cssCodeSplit: false,
    // One script and one stylesheet.
    rollupOptions: { output: { format: 'iife', inlineDynamicImports: true, entryFileNames: 'site.js', assetFileNames: 'site[extname]' } },
  },
});
