// A cursor theme for the pointer the browser draws: the shell's cursors
// and apps' named ones (cursor-shape-v1) come from the theme's images
// (served as PNGs by the server, src/server/cursors.rs).

import { Emitter } from './store';

interface Img { png: string; x: number; y: number }

/** Cursors the shell's own CSS uses (as --cur-<name> variables). */
const SHELL = ['default', 'pointer', 'text', 'crosshair', 'ew-resize', 'ns-resize', 'nwse-resize', 'nesw-resize', 'move', 'grab', 'grabbing', 'not-allowed'];

class CursorsStore extends Emitter {
  theme = '';
  size = 24;
  private cache = new Map<string, Img | null>();
  private loading = new Set<string>();

  set(theme: string, size: number) {
    if (theme === this.theme && size === this.size) return;
    this.theme = theme;
    this.size = size;
    this.applyShell();
    this.changed();
  }

  /** CSS for a cursor name: the theme's image if loaded (with the name to
   * fall back on), else the name (and it loads). */
  css(name: string): string {
    if (!this.theme || !/^[a-z-]+$/.test(name) || name === 'none') return name;
    const key = `${this.theme}/${this.size}/${name}`;
    const img = this.cache.get(key);
    if (img) return `url(${img.png}) ${img.x} ${img.y}, ${name}`;
    if (img === undefined) this.load(key);
    return name;
  }

  private load(key: string) {
    if (this.loading.has(key)) return;
    this.loading.add(key);
    const [theme, size, name] = key.split('/');
    fetch(`/api/cursor/${encodeURIComponent(theme)}/${size}/${name}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((img) => {
        this.cache.set(key, img);
        this.loading.delete(key);
        if (this.theme === theme) { this.applyShell(); this.changed(); }
      });
  }

  private applyShell() {
    const root = document.documentElement.style;
    for (const n of SHELL) {
      if (this.theme) root.setProperty(`--cur-${n}`, this.css(n));
      else root.removeProperty(`--cur-${n}`);
    }
  }
}
export const cursors = new CursorsStore();
