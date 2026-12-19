// Whether the login screen is shown: to a locked device until it's unlocked,
// or from Settings to see how it looks.

import { Emitter } from '@webde/client';
import type { ShellConfig } from '../../shell/config';
import { loadBackdrop } from '../saver/state';

/** The desktop's fading in, in ms (login-leaving in styles.css). */
const FADE_IN = 400;

class LoginScreenState extends Emitter {
  /** leaving: what's behind is fading in, and can be used already. */
  phase: 'off' | 'on' | 'leaving' = 'off';
  /** Only to see how it looks. */
  preview = false;
  private timer = 0;

  async show(preview = false) {
    if (this.phase === 'on') return;
    // (Its picture at once, if it can be had; it has a plain one if not.)
    if (preview) await loadBackdrop().catch(() => {});
    clearTimeout(this.timer);
    this.phase = 'on';
    this.preview = preview;
    const { classList } = document.documentElement;
    classList.remove('login-leaving');
    classList.add('login-on');
    this.changed();
  }

  leave() {
    if (this.phase !== 'on') return;
    this.phase = 'leaving';
    const { classList } = document.documentElement;
    classList.replace('login-on', 'login-leaving');
    this.timer = window.setTimeout(() => {
      classList.remove('login-leaving');
      this.phase = 'off';
      this.changed();
    }, FADE_IN);
    this.changed();
  }
}

export const loginScreen = new LoginScreenState();

/** What's behind everything now: the login screen can have a wallpaper of
 * its own. (It stays while the desktop fades in over it.) */
export const wallpaperNow = (c: ShellConfig) => (loginScreen.phase !== 'off' && c.login.wallpaper) || c.theme.wallpaper;
