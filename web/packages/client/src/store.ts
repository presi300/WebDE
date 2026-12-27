// Small shared state: a change notifier and the toasts. (React's hook for
// watching a notifier is in react.ts.)

/** Something a shell can watch: `subscribe` is called on `changed()`. */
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

export type ToastTone = 'neutral' | 'ok' | 'warning' | 'critical';

/** What can be done about a message: a button on it. */
export interface ToastAction { label: string; run: () => void }

/** Short messages at the bottom of the screen. `tone` 'critical' is for
 * what went wrong. */
class Toasts extends Emitter {
  items: { id: number; text: string; tone: ToastTone; action?: ToastAction }[] = [];
  private next = 1;
  show(text: string, ms = 2500, tone: ToastTone = 'neutral', action?: ToastAction) {
    const id = this.next++;
    this.items = [...this.items.filter((t) => t.text !== text), { id, text, tone, action }].slice(-4);
    this.changed();
    setTimeout(() => this.dismiss(id), ms);
    return id;
  }
  /** Takes one away before its time. */
  dismiss(id: number) {
    if (!this.items.some((t) => t.id === id)) return;
    this.items = this.items.filter((t) => t.id !== id);
    this.changed();
  }
}
export const toasts = new Toasts();
