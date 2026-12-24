// Opens the welcome tour when it's due: the first time WebDE is used, once
// on the desktop and once on a phone. Not before the settings have come from
// the server, which knows whether it was seen on another device.

import { lazy, Suspense } from 'react';
import type { Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { shell, useShell } from '../../shell/config';
import { tour, type TourKind } from './state';

const Tour = lazy(() => import('./Tour'));

/** `ready`: what it points at is on screen (no full-screen window, the
 * phone's home screen). It waits for that. */
export function TourHost({ s, kind, ready }: { s: Session; kind: TourKind; ready: boolean }) {
  useEmitter(tour);
  useEmitter(s);
  const seen = useShell().tour[kind];
  if (!ready || s.status !== 'open' || !shell.loaded || (seen && !tour.asked)) return null;
  return <Suspense fallback={null}><Tour key={kind} kind={kind} /></Suspense>;
}
