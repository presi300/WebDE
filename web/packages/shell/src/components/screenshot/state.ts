// Taking a screenshot: whether the capture screen is open, and where a
// finished picture goes. In the main script; the capture screen, the code
// that takes the picture and the editor load when they're first used.

import { Emitter, manager, toasts, type Session, type Win } from '@webde/client';

/** A finished picture. `scale`: its pixels per CSS pixel of the page, so
 * lines and text drawn on it look as thick as the rest. */
export interface Shot { image: HTMLCanvasElement; scale: number; taken: Date }

/** The editor's window, to start with (CSS px). */
const EDITOR_SIZE = { w: 1000, h: 640 };

export const screenshot = new (class extends Emitter {
  open = false;
  /** The page is the kiosk's: the server can take a picture of the real
   * screen. (Only its login says so; `?kiosk` in the address can be typed.) */
  realScreen = false;

  /** Choose what to capture. On a phone there's one window to see: it's
   * taken at once. */
  start() {
    const s = manager.active;
    if (!s) { toasts.show('Open a session first.'); return; }
    if (s.mobile || manager.info(s.id)?.mobile) {
      const w = s.focusedId === null ? undefined : s.wins.get(s.focusedId);
      if (w) this.window(s, w);
      else toasts.show('Open an app first. On phones, a screenshot captures the app in front.');
      return;
    }
    this.set(true);
  }

  set(open: boolean) {
    if (open === this.open) return;
    this.open = open;
    this.changed();
  }

  /** Capture one window now, and open the editor with it. */
  async window(s: Session, w: Win) {
    try {
      const { grabWindow } = await import('./grab');
      this.edit(s, grabWindow(s, w));
    } catch (e) { failed(e); }
  }

  /** Open a picture in an editor window of its own. */
  edit(s: Session, shot: Shot) {
    s.openWeb('screenshot', 'Screenshot', EDITOR_SIZE, { shot }, { another: true });
  }
})();

/** Say why there's no picture. */
export const failed = (e: unknown) => toasts.show(`Couldn’t take a screenshot: ${e instanceof Error ? e.message : e}`, 6000, 'critical');
