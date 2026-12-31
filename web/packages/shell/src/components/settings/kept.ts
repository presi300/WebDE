// State that Settings loads from the server, as it last was: opened again, a
// section shows that at once and what has changed since a moment later. (Over
// a slow connection it said “Loading…” each time.) Gone with the page.

import { useCallback, useState } from 'react';

const kept = new Map<string, unknown>();

/** `useState` for what the server says, kept under `name`. */
export function useKept<T>(name: string, first: T): [T, (value: T) => void] {
  const [value, set] = useState<T>(() => (kept.has(name) ? kept.get(name) as T : first));
  const keep = useCallback((value: T) => { kept.set(name, value); set(value); }, [name]);
  return [value, keep];
}
