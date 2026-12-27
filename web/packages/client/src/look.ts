// What apps should look like: dark or light, the accent colour,
// animations, the cursor theme. Apps get it through the Settings portal
// and XCURSOR_*; the library draws named cursors from the theme. The shell
// sets it from its own settings.

import { Emitter } from './store';

export interface Look {
  dark: boolean;
  /** A CSS colour (#rrggbb). */
  accent: string;
  animations: boolean;
  /** An installed cursor theme's name; empty: the browser's own cursors. */
  cursorTheme: string;
  cursorSize: number;
  /** An installed icon theme's name, for apps and `iconUrl`; empty: apps' own. */
  iconTheme?: string;
  /** Apps' font, as GTK writes one ("Noto Sans 11", in points); empty: their
   * own. */
  font?: string;
  /** The colour scheme, for terminals: sixteen colours (#rrggbb) in base16's
   * order. */
  colors?: string[];
  /** Terminals get it, open ones too. */
  terminals?: boolean;
  /** GTK and KDE apps get it, when they next open. (Left out: they're left
   * as they are.) */
  apps?: boolean;
}

class LookStore extends Emitter {
  value: Look = { dark: true, accent: '#8ca0ff', animations: true, cursorTheme: '', cursorSize: 24 };

  set(l: Partial<Look>) {
    const next = { ...this.value, ...l };
    if (JSON.stringify(next) === JSON.stringify(this.value)) return;
    this.value = next;
    this.changed();
  }
}
export const look = new LookStore();
