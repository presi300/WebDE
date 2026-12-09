// Small shared state for React components: a change notifier, the hook
// that watches one, and the toasts.

import { useSyncExternalStore } from 'react';

/** Something React components can watch: `changed()` re-renders them. */
export class Emitter {
  private listeners = new Set<() => void>();
  version = 0;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };

  getVersion = () => this.version;

  changed() {
    this.version++;
    for (const fn of [...this.listeners]) fn();
  }
}

/** Re-render when `e` changes. */
export function useEmitter(e: Emitter | null | undefined): number {
  return useSyncExternalStore(e ? e.subscribe : noop, e ? e.getVersion : zero);
}
const noop = () => () => {};
const zero = () => 0;

/** Short messages at the bottom of the screen. */
export const toasts = new (class extends Emitter {
  items: { id: number; text: string }[] = [];
  private next = 1;
  show(text: string, ms = 2500) {
    const id = this.next++;
    this.items = [...this.items.filter((t) => t.text !== text), { id, text }].slice(-4);
    this.changed();
    setTimeout(() => {
      this.items = this.items.filter((t) => t.id !== id);
      this.changed();
    }, ms);
  }
})();
