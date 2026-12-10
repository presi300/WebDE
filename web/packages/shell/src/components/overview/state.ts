// Whether the overview is open (in the main script; the overview itself
// loads when first opened).

import { Emitter, manager } from '@webde/client';

export const overview = new (class extends Emitter {
  open = false;
  set(open: boolean) {
    const s = manager.active;
    // A phone has its own switcher instead.
    if (open && s && (s.mobile || manager.info(s.id)?.mobile)) { s.setOverlay(s.overlay === 'switcher' ? null : 'switcher'); return; }
    if (open === this.open) return;
    this.open = open;
    this.changed();
  }
  toggle() { this.set(!this.open); }
})();
