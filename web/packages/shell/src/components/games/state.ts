// The panel over a game: whether it's open, and which window it's about (in
// the main script; the panel itself loads when first opened).

import { Emitter, manager, type Session, type Win } from '@webde/client';

export const gamePanel = new (class extends Emitter {
  open = false;
  set(open: boolean) {
    if (open === this.open || (open && !manager.active)) return;
    this.open = open;
    this.changed();
  }
  toggle() { this.set(!this.open); }
})();

/** The window that fills the screen, or its tab: what widgets pinned over
 * games show on. */
export function gameOf(s: Session | null): Win | undefined {
  if (!s || s.status !== 'open') return undefined;
  if (s.ownWindow !== null) return s.wins.get(s.ownWindow);
  return s.fullscreenShown && s.focusedId !== null ? s.wins.get(s.focusedId) : undefined;
}
