// WebDE as an installed app (a PWA): whether it's open as one, installing
// it, and its title bar, which the page can draw into (Chromium's Window
// Controls Overlay, once the user turns it on in the title bar).

import { Emitter, kiosk } from '@webde/client';

declare global {
  /** Vite's: true on its dev server. */
  interface ImportMeta { readonly env: { readonly DEV: boolean } }
}

/** Chromium's event with its install prompt. */
interface InstallPrompt extends Event { prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }> }

/** Where the page may draw in the title bar, between the window's buttons. */
interface TitleBarOverlay extends EventTarget { visible: boolean; getTitlebarAreaRect(): DOMRect }

const overlay = (navigator as Navigator & { windowControlsOverlay?: TitleBarOverlay }).windowControlsOverlay;
/** Safari on iPhones and iPads says it here instead. */
const iosStandalone = () => (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const installed = new (class extends Emitter {
  private offered: InstallPrompt | null = null;
  /** The page reaches up into the window's title bar. */
  titleBar = false;

  /** This is the app's own window, not a browser tab. */
  get here() {
    return iosStandalone() || ['standalone', 'window-controls-overlay', 'minimal-ui'].some((mode) => matchMedia(`(display-mode: ${mode})`).matches);
  }

  /** The browser can install it when asked to. */
  get canInstall() { return !!this.offered; }

  /** Show the browser's install question. */
  async install() {
    const offered = this.offered;
    if (!offered) return;
    // (It can be used once; the browser sends another if it's dismissed.)
    this.offered = null;
    this.changed();
    await offered.prompt();
  }

  /** From the page's start: the browser offers its prompt only once. */
  watch() {
    window.addEventListener('beforeinstallprompt', (e) => { this.offered = e as InstallPrompt; this.changed(); });
    window.addEventListener('appinstalled', () => { this.offered = null; this.changed(); });
    if (overlay) {
      overlay.addEventListener('geometrychange', () => this.measure());
      this.measure();
    }
  }

  /** The free part of the title bar, for the styles. */
  private measure() {
    this.titleBar = overlay!.visible;
    const root = document.documentElement.style;
    if (this.titleBar) {
      const r = overlay!.getTitlebarAreaRect();
      root.setProperty('--title-left', `${r.left}px`);
      root.setProperty('--title-right', `${Math.max(0, window.innerWidth - r.right)}px`);
      root.setProperty('--title-height', `${r.bottom}px`);
    }
    this.changed();
  }
})();

/** Keep the shell's files in the browser (public/sw.js), for when the server
 * can't be reached. Browsers allow it only over HTTPS with a certificate
 * they trust, or on the server itself. */
export function keepShellFiles() {
  // (Not the kiosk: it's on the server. Nor the dev server's changing files.)
  if (kiosk || import.meta.env.DEV || !navigator.serviceWorker) return;
  navigator.serviceWorker.register('/sw.js').catch((e) => console.info(`WebDE's files aren't kept in this browser: ${e}`));
}
