// The welcome tour: whether it's asked for again, and when it's due (in the
// main script; the tour itself loads when it opens).

import { Emitter, manager } from '@webde/client';
import { shell } from '../../shell/config';

/** The desktop and the phone's shell each have a tour, shown once. */
export type TourKind = 'desktop' | 'phone';

export const tour = new (class extends Emitter {
  /** Settings asked for it: it opens though it was seen. */
  asked = false;

  start() {
    this.asked = true;
    // (On a phone it's about the home screen, which Settings covers.)
    if (manager.active?.mobile) manager.active.setOverlay('home');
    this.changed();
  }

  /** Seen to its end, or skipped: it doesn't open by itself again. */
  finish(kind: TourKind) {
    this.asked = false;
    if (!shell.get().tour[kind]) shell.update((c) => { c.tour[kind] = true; return c; });
    this.changed();
  }
})();
