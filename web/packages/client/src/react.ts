// React hooks for the client library (the rest of it doesn't use React).

import { useSyncExternalStore } from 'react';
import type { Emitter } from './store';

/** Re-render when `e` changes. */
export function useEmitter(e: Emitter | null | undefined): number {
  return useSyncExternalStore(e ? e.subscribe : noop, e ? e.getVersion : zero);
}
const noop = () => () => {};
const zero = () => 0;
