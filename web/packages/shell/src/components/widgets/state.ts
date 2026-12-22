// Whether the widget picker is open, and for where (in the main script; the
// picker itself loads when first opened).

import { Emitter } from '@webde/client';
import type { Place } from './model';

export const picker = new (class extends Emitter {
  place: Place | null = null;
  open(place: Place) { this.place = place; this.changed(); }
  close() { this.place = null; this.changed(); }
})();
