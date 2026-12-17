// Page-wide events go to the session in front.

import { activeSession, retryClipboardWrite } from './Session';
import { keysink } from './page';
import { manager } from './manager';
import { installMediaSession } from './media';
import { installGamepads } from './gamepads';
import { installKiosk } from '../kiosk';
import { look } from '../look';
import { cursors } from '../cursors';
import { installShortcuts } from './shortcuts';

export function installGlobalInput() {
  const s = activeSession;
  const sink = keysink();
  installMediaSession();
  installGamepads();
  installKiosk();
  // Apps follow the shell's look (Settings portal).
  const applyCursors = () => cursors.set(look.value.cursorTheme, look.value.cursorSize);
  applyCursors();
  cursors.subscribe(() => { for (const x of manager.sessions.values()) x.refreshCursor(); });
  look.subscribe(() => {
    applyCursors();
    for (const x of manager.sessions.values()) x.sendAppearance();
  });

  // Shortcuts first: their keys never reach the app.
  installShortcuts();
  // TEMPORARY, see compareEnlarging.
  window.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.altKey || e.code !== 'KeyU' || e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    s()?.compareEnlarging();
  });
  window.addEventListener('keydown', (e) => s()?.onKeyDown(e));
  window.addEventListener('keyup', (e) => s()?.onKeyUp(e));
  window.addEventListener('focus', () => s()?.onWindowFocus());
  document.addEventListener('paste', (e) => s()?.onPaste(e), true);
  sink.addEventListener('input', (e) => s()?.onKeysinkInput(e as InputEvent));
  sink.addEventListener('compositionstart', () => s()?.onCompositionStart());
  sink.addEventListener('compositionupdate', (e) => s()?.onCompositionUpdate(e));
  sink.addEventListener('compositionend', (e) => s()?.onCompositionEnd(e));
  sink.addEventListener('blur', () => s()?.onKeysinkBlur());
  window.visualViewport?.addEventListener('resize', () => s()?.onViewportResize());

  for (const ev of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(ev, () => {
      retryClipboardWrite();
      s()?.onGesture();
    }, true);
  }
  document.addEventListener('pointerdown', (e) => s()?.onPointerDownCapture(e), true);
  document.addEventListener('pointermove', (e) => s()?.onPointerMoveCapture(e), true);
  document.addEventListener('pointerup', (e) => s()?.onPointerUpCapture(e), true);

  window.addEventListener('blur', () => s()?.onBlur());
  // Something of the shell's took the keyboard (all windows, the launcher, a
  // dialog): it needs the mouse too.
  document.addEventListener('focusin', (e) => { if (e.target !== sink) s()?.freeMouse(); });
  document.addEventListener('pointerlockerror', () => s()?.onPointerLockError());
  document.addEventListener('pointerlockchange', () => s()?.onPointerLockChange());
  document.addEventListener('visibilitychange', () => {
    for (const x of manager.sessions.values()) x.onVisibilityChange();
  });

  // Over anything but a window, dropping does nothing (and the browser
  // mustn't open dropped files itself), unless something in the shell
  // took the drag (cancelled its dragover), e.g. a window dropped on a
  // desktop in the overview.
  document.addEventListener('dragover', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
    s()?.onDocDragOver();
  });
  document.addEventListener('drop', (e) => { e.preventDefault(); s()?.onDocDrop(); });
  document.addEventListener('dragleave', (e) => s()?.onDocDragLeave(e));

  if ((navigator as any).keyboard?.lock) {
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement) (navigator as any).keyboard.lock().catch(() => {});
    });
  }
  // Re-announce the output when the zoom / device pixel ratio changes.
  (function watchScale() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      for (const x of manager.sessions.values()) x.sendOutput();
      watchScale();
    }, { once: true });
  })();
}
