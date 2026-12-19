// Backdrop.tsx, when something needs it: an animated wallpaper, the
// screensaver, the login screen. It stays the same one from the login screen
// to the desktop, so the picture goes on.

import { lazy, Suspense, type ComponentType } from 'react';
import { useEmitter } from '@webde/client/react';
import { useShell } from '../../shell/config';
import { shaderOf } from '../../shell/wallpapers';
import { loginScreen } from '../login/state';
import { loadBackdrop, saver } from './state';

// (If it doesn't load, the desktop draws a plain picture instead.)
const Backdrop = lazy((): Promise<{ default: ComponentType }> => loadBackdrop().catch(() => ({ default: () => null })));

/** `desktop`: there's one in front (not a window's own tab). */
export function BackdropHost({ desktop }: { desktop: boolean }) {
  const cfg = useShell();
  useEmitter(saver);
  useEmitter(loginScreen);
  const needed = loginScreen.phase !== 'off' || (desktop && (!!shaderOf(cfg.theme.wallpaper) || saver.phase !== 'off'));
  return needed && <Suspense fallback={null}><Backdrop /></Suspense>;
}
