// What the shell shows over a game: the widgets pinned there while it's
// played, and with Super+G the panel (GamePanel.tsx).

import { lazy, Suspense, useEffect } from 'react';
import type { Session } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { WidgetBoard } from '../widgets/Board';
import { gameOf, gamePanel } from './state';

const GamePanel = lazy(() => import('./GamePanel'));

export function OverGame({ s, phone }: { s: Session; phone?: boolean }) {
  useEmitter(s);
  useEmitter(gamePanel);
  // (It belongs to the session it was opened over.)
  useEffect(() => () => gamePanel.set(false), [s]);
  if (gamePanel.open) return <Suspense fallback={null}><GamePanel s={s} phone={phone} /></Suspense>;
  // Placed for a desktop's screen, they'd cover a phone's.
  return gameOf(s) && !phone ? <div className="over-game playing"><WidgetBoard place="overlay" playing /></div> : null;
}
