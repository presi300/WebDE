// Hooks for a shell to change how the window manager (windows.ts) places
// and maximizes windows. One policy per page: the shell sets it once, before
// windows arrive. Everything not hooked keeps the library's defaults.

import type { Rect, Win } from './types';

export interface Point { x: number; y: number }

/** What a hook knows about the desktop. */
export interface DesktopInfo {
  width: number;
  height: number;
  /** The desktop minus what apps' bars (layer surfaces) reserve. */
  workArea: Rect;
  /** True on a phone-sized screen, where windows fill the screen. */
  mobile: boolean;
}

export interface WindowPolicy {
  /** Where a new window goes: the top left of its frame, in desktop
   * pixels. Asked before its first frame, so its size isn't known yet
   * (`w.geo` is unset). `cascade()` gives the default place (each new window
   * a step down and right of the last). Not asked for windows restored as
   * they were in another tab, X11 windows that chose their own place, or on
   * mobile; dialogs are centred on their parent once their size is known. */
  place?(w: Win, desk: DesktopInfo, cascade: () => Point): Point;
  /** The area a maximized window fills (its title bar included).
   * Default: the work area. */
  maximizedArea?(w: Win, desk: DesktopInfo): Rect;
  /** Whether dragging a window to a screen edge snaps it (to a half, a
   * quarter, or maximized at the top). Asked as each drag starts.
   * Default: yes. */
  snapping?(): boolean;
}

let current: WindowPolicy = {};

/** Change how windows are placed and maximized (see WindowPolicy). */
export function setWindowPolicy(p: WindowPolicy) {
  current = p;
}

export const windowPolicy = () => current;
