// Session layer 4 of 6: the pointer. Mouse, touch and wheel input on a
// window's surface, pointer lock, an app's drag and drop, and files or
// text dropped from the browser.

import type { OfferedFiles } from '../downloads';
import { kiosk } from '../kiosk';
import { toasts } from '../store';
import { reportError } from '../log';
import { BTN, BUTTON_BIT } from './evdev';
import { Moving } from './move';
import type { Win } from './types';

/** Browsers can report one bogus leap just after locking the pointer (the
 * cursor's jump to the lock point): movement over LOCK_LEAP px within
 * LOCK_SETTLE ms of locking is dropped (a sudden camera spin in games). */
const LOCK_SETTLE = 200;
const LOCK_LEAP = 250;
/** The host's unlock is held back this long, in case the lock comes
 * straight back (see onHostPointerLock). */
const UNLOCK_DELAY = 350;
/** Mouse wheels report whole lines or integer steps of at least
 * WHEEL_STEP px; touchpads small fractions. A wheel click is sent as
 * WHEEL_CLICK px (what Wayland apps expect of one notch). */
const WHEEL_STEP = 50;
const WHEEL_CLICK = 15;
/** Browsers don't say when a touchpad scroll ends: no scrolling for this
 * long ends it (apps are told, see endScroll). Longer than the gaps
 * between a touchpad's events, shorter than a pause anyone notices. */
const SCROLL_END = 150;
/** Browsers give a touchpad pinch as Ctrl+wheel, with this much scrolling
 * for each e times bigger or smaller. */
const PINCH_SCROLL = 100;
/** Dropped files are sent in pieces of this many bytes, each once the
 * last has left (so a big file isn't held in memory); a progress note
 * shows from UPLOAD_NOTE bytes. */
const UPLOAD_CHUNK = 1 << 20;
const UPLOAD_NOTE = 4 << 20;
/** The kinds of binary message files are sent as. */
const DROPPED_FILE = 3;
export const PASTED_FILE = 4;
/** The host drops at the pointer up to ~650 ms after the upload: the
 * pointer is kept still this long. */
const DROP_SETTLE = 700;

export abstract class Pointer extends Moving {
  private touchSlots = new Map<number, number>();
  protected dnd = { on: false, icon: document.createElement('canvas'), dx: 0, dy: 0 };
  /** The files an app drags now, if this device could have them: a shell
   * shows a place to drop them that downloads them (`downloadFiles`). `y`:
   * where on the page the pointer was then. */
  draggedFiles: OfferedFiles & { y: number } | null = null;
  private bdrag = { active: false, uploading: false, overId: null as number | null };
  protected lockWin: Win | null = null;
  private lockPending = false;
  /** The app has the pointer locked, the browser didn't capture it: its
   * movement still goes to the app as relative motion. */
  private softLock = false;
  /** Why the browser last refused pointer lock (Settings → Displays & input → Mouse capture test). */
  lockError = '';
  private unlockTimer = 0;
  /** A touchpad scroll under way: the axes it moved (1 horizontal, 2
   * vertical), and when it ends. */
  private scrollAxes = 0;
  private scrollTimer = 0;
  /** A touchpad pinch under way: how far apart the fingers are (1 at the
   * start) and how far they've turned; `own`: from Safari's own events. */
  private pinch: { scale: number; turn: number; own: boolean } | null = null;
  /** When the browser's pointer lock last took hold. */
  private lockedAt = 0;

  /** Ctrl is held on the keyboard (a pinch also says it is). */
  protected abstract ctrlHeld(): boolean;

  // ------------------------------------------------------------ input

  protected attachInput(w: Win) {
    const s = w.surface!;
    const c = s.hit;
    // Coordinates are relative to the surface (canvas) origin, in CSS px.
    const local = (e: { clientX: number; clientY: number }) => {
      const r = s.canvas.getBoundingClientRect();
      // Shown scaled (fitScale): back to the window's own pixels.
      const fit = s.canvas.offsetWidth ? r.width / s.canvas.offsetWidth : 1;
      const k = Math.abs(fit - 1) < 0.01 ? 1 : fit; // (offsetWidth is rounded)
      return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k };
    };
    // Touch goes to apps as wl_touch, not as an emulated mouse. Touch
    // pointers are implicitly captured by the element they went down on.
    const onTouch = (e: PointerEvent, kind: 'down' | 'motion' | 'up') => {
      if (e.pointerType !== 'touch') return false;
      e.preventDefault();
      let slot = this.touchSlots.get(e.pointerId);
      if (kind === 'down') {
        if (slot !== undefined) return true;
        const used = new Set(this.touchSlots.values());
        for (slot = 0; used.has(slot); slot++);
        this.touchSlots.set(e.pointerId, slot);
      } else if (slot === undefined) {
        return true;
      }
      if (kind === 'up') this.touchSlots.delete(e.pointerId);
      if (kind === 'down') {
        this.lastTouch = true;
        this.pointer.x = e.clientX; this.pointer.y = e.clientY; this.pointer.id = e.pointerId;
      }
      // While the shell moves the window (the app asked), the finger
      // moves the window, not things in it.
      if (kind === 'motion' && this.dragging) return true;
      this.send({ t: 'touch', kind, id: w.id, slot, ...local(e) });
      return true;
    };
    // A pen says everything about itself each time; the host gives it to
    // apps as a pen, or as a mouse if they don't know pens.
    const onPen = (e: PointerEvent) => {
      if (e.pointerType !== 'pen' || document.pointerLockElement === c) return false;
      this.pointer.x = e.clientX; this.pointer.y = e.clientY;
      this.pointer.overId = w.id;
      // While the shell moves the window (the app asked), the pen moves
      // the window, not things in it.
      if (e.type === 'pointermove' && this.dragging) return true;
      // Browsers hand over a frame's worth of movements at once; a line
      // drawn needs them all.
      const all = e.type === 'pointermove' ? e.getCoalescedEvents?.() ?? [] : [];
      for (const p of all.length ? all : [e]) {
        this.send({
          t: 'pen', id: w.id, ...local(p), dx: p.movementX || 0, dy: p.movementY || 0, buttons: p.buttons,
          pressure: p.pressure, tilt: [p.tiltX || 0, p.tiltY || 0], twist: p.twist || 0, ago: Math.max(0, e.timeStamp - p.timeStamp),
        });
      }
      return true;
    };
    c.addEventListener('pointercancel', (e) => {
      if (e.pointerType === 'pen') this.send({ t: 'pen_away' });
      if (e.pointerType === 'touch' && this.touchSlots.delete(e.pointerId) && this.touchSlots.size === 0) {
        this.send({ t: 'touch', kind: 'cancel' });
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (onTouch(e, 'motion')) return;
      if (this.bdrag.uploading) return; // the drop's target must stay put
      if (onPen(e)) return;
      // A button pressed or released while another is held (right-click
      // aiming while firing) comes as a move, not a down or up.
      if (e.button >= 0 && e.button < BTN.length && !this.altDrag) {
        this.send({ t: 'button', button: BTN[e.button], pressed: (e.buttons & BUTTON_BIT[e.button]) !== 0 });
        e.preventDefault();
      }
      // Under pointer lock only the raw movement means anything.
      if (document.pointerLockElement === c) {
        const dx = e.movementX, dy = e.movementY;
        // Browsers can report one bogus leap just after locking (the
        // cursor's jump to the lock point): a sudden camera spin in games.
        if (performance.now() - this.lockedAt < LOCK_SETTLE && Math.abs(dx) + Math.abs(dy) > LOCK_LEAP) return;
        if (dx || dy) this.send({ t: 'rel', dx, dy });
        return;
      }
      this.pointer.x = e.clientX; this.pointer.y = e.clientY;
      this.pointer.overId = w.id;
      this.send({ t: 'motion', id: w.id, ...local(e), dx: e.movementX || 0, dy: e.movementY || 0 });
    });
    c.addEventListener('pointerdown', (e) => {
      if (onTouch(e, 'down')) return;
      this.lastTouch = false;
      const pen = e.pointerType === 'pen';
      if (e.button >= BTN.length && !pen) return;
      this.pointer.x = e.clientX; this.pointer.y = e.clientY; this.pointer.id = e.pointerId;
      // Alt+drag moves the window (the only way to move undecorated
      // clients); Alt+right-drag resizes it.
      if (e.altKey && (e.button === 0 || e.button === 2) && w.kind === 'toplevel') {
        e.preventDefault();
        this.altDrag = true;
        this.altGesture(w, e);
        return;
      }
      if (document.pointerLockElement === c) {
        this.send({ t: 'button', button: BTN[e.button], pressed: true });
        e.preventDefault();
        return;
      }
      // Layer surfaces that take the keyboard get it when clicked (the
      // host does the same); a click elsewhere gives it back.
      if (w.kind === 'layer' && w.keyboard !== 'none') this.setKeyLayer(w.id);
      else if (w.kind !== 'layer' && w.kind !== 'popup') this.keyLayer = null;
      // A click is the gesture the browser wanted: capture now.
      const locking = this.recapture(w);
      // Implicit grab, like Wayland: the window keeps getting motion while
      // a button is held, even outside its bounds.
      // (The browser refuses that while it captures the mouse, or is about
      // to as the app asked just now; capturing does the same.)
      if (!locking && !this.lockPending) c.setPointerCapture(e.pointerId);
      if (!onPen(e)) {
        this.send({ t: 'motion', id: w.id, ...local(e) });
        this.send({ t: 'button', button: BTN[e.button], pressed: true });
      }
      e.preventDefault();
    });
    c.addEventListener('pointerup', (e) => {
      if (onTouch(e, 'up')) return;
      if (e.button >= BTN.length && e.pointerType !== 'pen') return;
      if (this.altDrag) { this.altDrag = false; return; }
      if (onPen(e)) return;
      this.send({ t: 'button', button: BTN[e.button], pressed: false });
    });
    c.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'touch') return;
      // The end of a scroll goes to the window it was on.
      this.endScroll();
      this.endPinch();
      if ((e.buttons === 0 || this.dnd.on) && this.pointer.overId === w.id) {
        this.pointer.overId = null;
        this.send({ t: e.pointerType === 'pen' && !this.dnd.on ? 'pen_away' : 'leave' });
      }
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      // Mouse wheels report whole lines or big integer pixel steps;
      // touchpads report small fractional pixel deltas.
      const discrete = e.deltaMode !== 0 || (Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= WHEEL_STEP);
      if (e.ctrlKey && !this.ctrlHeld() && !discrete) {
        if (this.pinch?.own) return;
        this.endScroll();
        this.movePinch((this.pinch?.scale ?? 1) * Math.exp(-e.deltaY / PINCH_SCROLL), 0);
        clearTimeout(this.scrollTimer);
        this.scrollTimer = window.setTimeout(() => this.endPinch(), SCROLL_END);
        return;
      }
      this.endPinch();
      const norm = (v: number) => (discrete ? Math.sign(v) * WHEEL_CLICK : v);
      if (discrete) this.endScroll();
      this.send({ t: 'axis', dx: norm(e.deltaX), dy: norm(e.deltaY), discrete });
      if (!discrete) {
        this.scrollAxes |= (e.deltaX ? 1 : 0) | (e.deltaY ? 2 : 0);
        clearTimeout(this.scrollTimer);
        this.scrollTimer = window.setTimeout(() => this.endScroll(), SCROLL_END);
      }
    }, { passive: false });
    // Safari has events of its own for a pinch (on a phone also for two
    // fingers on the screen, which the app already gets as touches).
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      c.addEventListener(type, (ev) => {
        ev.preventDefault();
        if (this.touchSlots.size) return;
        const e = ev as Event & { scale: number; rotation: number };
        if (type === 'gestureend') return this.endPinch();
        if (type === 'gesturestart') { this.endScroll(); this.endPinch(); }
        this.movePinch(e.scale, e.rotation, true);
      });
    }
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    // No autoscroll or middle-click paste from the browser.
    c.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    c.addEventListener('auxclick', (e) => e.preventDefault());
    // Drags from outside the page (files, text, links).
    c.addEventListener('dragover', (e) => {
      if (this.bdrag.uploading) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = 'copy';
      if (!this.bdrag.active) {
        const types = [...e.dataTransfer!.types];
        this.bdrag.active = true;
        this.send({ t: 'drag_start', files: types.includes('Files'), text: types.includes('text/plain'), uri: types.includes('text/uri-list') });
      }
      this.bdrag.overId = w.id;
      this.send({ t: 'motion', id: w.id, ...local(e) });
    });
    c.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this.bdrag.active && !this.bdrag.uploading) this.browserDrop(e.dataTransfer!);
    });
  }

  /** Clicks anywhere outside a popup dismiss open popups (menus); clicks
   * on a window blocked by a modal dialog bring the dialog forward. */
  onPointerDownCapture(e: PointerEvent) {
    const t = e.target as Element;
    if (!t.closest('.popup') && [...this.wins.values()].some((w) => w.kind === 'popup')) this.send({ t: 'dismiss_popups' });
    const blockedEl = t.closest('.window.blocked') as HTMLElement | null;
    if (blockedEl) {
      const p = this.wins.get(Number(blockedEl.dataset.id));
      const d = p && this.modalFor(p);
      if (d) {
        e.stopPropagation();
        e.preventDefault();
        this.focus(d.id);
        this.ringBell(d);
      } else if (p && t.closest('.content')) {
        // Its file dialog is part of it, and its title bar still moves both.
        e.stopPropagation();
        e.preventDefault();
        this.focus(p.id);
        this.ringBell(p);
      }
    }
  }

  // ------------------------------------------------------------ pointer lock
  //
  // An app (usually a game) locked the pointer. Browsers only grant pointer
  // lock shortly after a user gesture, and Esc always releases it; either
  // way the host is told, and the app gets the pointer back on the next
  // click or key press in its window.

  /** End a touchpad scroll: apps wait for this to snap back content
   * scrolled past its end, and to let go of the widget being scrolled. */
  protected endScroll() {
    clearTimeout(this.scrollTimer);
    if (!this.scrollAxes) return;
    this.send({ t: 'axis_stop', h: (this.scrollAxes & 1) !== 0, v: (this.scrollAxes & 2) !== 0 });
    this.scrollAxes = 0;
  }

  /** A touchpad pinch, beginning or going on: `scale` and `turn` (degrees
   * clockwise) since it began. */
  private movePinch(scale: number, turn: number, own = false) {
    this.send({ t: 'pinch', scale, rotation: turn - (this.pinch?.turn ?? 0) });
    this.pinch = { scale, turn, own };
  }

  private endPinch() {
    if (!this.pinch) return;
    this.pinch = null;
    clearTimeout(this.scrollTimer);
    this.send({ t: 'pinch', end: true });
  }

  /** Let go of a mouse an app holds, as the user moves on to something
   * else: the app gets it back on the next click or key press in its window. */
  freeMouse() {
    if (!this.lockWin) return;
    clearTimeout(this.unlockTimer);
    this.unlockTimer = 0;
    this.lockWin = null;
    this.softLock = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.send({ t: 'pointer_lock_lost' });
    // A button held when the lock ended will never see its release.
    this.send({ t: 'release_buttons' });
  }

  /** The host turns the lock off and straight back on whenever Xwayland
   * re-creates it (X11 games do this around pointer warps and grabs).
   * The browser won't re-lock without a fresh click, so the release is
   * held back briefly and cancelled if the lock comes straight back. */
  protected onHostPointerLock(w: Win | null) {
    clearTimeout(this.unlockTimer);
    this.unlockTimer = 0;
    if (w && w === this.lockWin && document.pointerLockElement === w.surface?.hit) return;
    if (!w && this.lockWin && document.pointerLockElement) {
      this.unlockTimer = window.setTimeout(() => { this.unlockTimer = 0; this.pointerLock(null); }, UNLOCK_DELAY);
      return;
    }
    this.pointerLock(w);
  }

  /** Ask the browser for the mouse again, if it refused it to this window. */
  protected recapture(w: Win | null) {
    if (!w || !this.softLock || this.lockWin !== w || this.lockPending) return false;
    this.pointerLock(w);
    return true;
  }

  protected async pointerLock(w: Win | null) {
    if (!w || !w.surface) {
      this.lockWin = null;
      this.softLock = false;
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    this.lockWin = w;
    // A failed request also fires 'pointerlockerror'; while one is in
    // flight the code below decides (it may retry without
    // unadjustedMovement).
    this.lockPending = true;
    const hit = w.surface.hit as HTMLElement & { requestPointerLock(o?: { unadjustedMovement?: boolean }): Promise<void> };
    try {
      // Raw (unaccelerated) movement where supported (Chromium).
      await hit.requestPointerLock({ unadjustedMovement: true });
      this.softLock = false;
    } catch (err: any) {
      try {
        if (err && (err.name === 'NotSupportedError' || err.name === 'TypeError')) await hit.requestPointerLock();
        else throw err;
        this.softLock = false;
      } catch (e: any) {
        // The browser won't capture the mouse now (no recent click, or
        // it refuses). The app keeps its lock all the same: the movement
        // still reaches it (only its pointer stays put), so a game's
        // camera doesn't jump when it re-centres. Clicking the window
        // tries again.
        if (this.lockWin === w) {
          const said = this.softLock;
          this.softLock = true;
          this.lockError = `${e?.name || 'Error'}: ${e?.message || e}`;
          if (!said) toasts.show('Click the window to capture the mouse.');
        }
      }
    } finally {
      this.lockPending = false;
      // Let go of meanwhile (freeMouse).
      if (!this.lockWin && document.pointerLockElement === hit) document.exitPointerLock();
    }
  }

  onPointerLockError() {
    if (this.lockWin && !this.lockPending) {
      this.softLock = true;
      toasts.show('Click the window to capture the mouse.');
    }
  }

  onPointerLockChange() {
    if (document.pointerLockElement) this.lockedAt = performance.now();
    if (!document.pointerLockElement && this.lockWin && !this.softLock) {
      this.freeMouse(); // released by the user (Esc) or the browser
    }
  }

  // ------------------------------------------------------------ drag and drop
  // An app started a drag (the host runs it). Stop capturing the pointer
  // for the source window so motion and the drop reach the window under
  // the pointer, and show the drag icon.

  protected setDnd(on: boolean) {
    this.dnd.on = on;
    if (on) {
      for (const w of this.wins.values()) {
        if (w.surface && this.pointer.id != null && w.surface.hit.hasPointerCapture(this.pointer.id)) w.surface.hit.releasePointerCapture(this.pointer.id);
      }
      this.moveDragIcon();
    } else {
      this.dnd.icon.classList.add('hidden');
      for (const w of this.wins.values()) if (w.kind === 'override') w.carried = false;
      this.dropCarried();
      this.draggedFiles = null;
      this.changed();
    }
  }

  /** An X11 window that places itself has moved. If a drag is on, it's the
   * picture an X11 app shows of what's dragged: it's under the pointer, and
   * what's below it is meant. */
  protected onOverrideMoved(w: Win, to: { x: number; y: number }) {
    w.ox = to.x; w.oy = to.y;
    this.layout(w);
    if (this.dnd.on && !w.carried) { w.carried = true; this.changed(); }
  }

  protected onDraggedFiles(files: OfferedFiles) {
    if (!this.dnd.on || kiosk) return;
    this.draggedFiles = { id: files.id, name: files.name, count: files.count, y: this.pointer.y };
    this.changed();
  }

  protected onDragIcon(buf: ArrayBuffer) {
    const dv = new DataView(buf);
    const [iw, ih] = [dv.getUint32(1, true), dv.getUint32(5, true)];
    // Sent as a hotspot: the negated offset from the pointer.
    [this.dnd.dx, this.dnd.dy] = [-dv.getInt32(9, true), -dv.getInt32(13, true)];
    if (!iw || !ih || !this.dnd.on) { this.dnd.icon.classList.add('hidden'); return; }
    this.dnd.icon.width = iw;
    this.dnd.icon.height = ih;
    this.dnd.icon.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(buf, 17, iw * ih * 4), iw, ih), 0, 0);
    this.dnd.icon.classList.remove('hidden');
    this.moveDragIcon();
  }

  private moveDragIcon() {
    this.dnd.icon.style.transform = `translate(${this.pointer.x + this.dnd.dx}px, ${this.pointer.y + this.dnd.dy}px)`;
  }

  onPointerMoveCapture(e: PointerEvent) {
    if (!this.dnd.on) return;
    this.pointer.x = e.clientX; this.pointer.y = e.clientY;
    this.moveDragIcon();
  }

  /** Dropped outside any window: the app still needs the button release to
   * end the drag (as a cancel, since nothing is under the pointer). */
  onPointerUpCapture(e: PointerEvent) {
    // Every button is up now. If its release didn't reach an app window
    // (it ended over the shell, or the window went away mid-click), the
    // host would keep thinking it's held: after the window handlers have
    // run, make sure it's released. The host ignores this when nothing
    // is held.
    if (e.buttons === 0 && !(e.target as Element).closest?.('.hit')) setTimeout(() => this.send({ t: 'release_buttons' }), 0);
    if (!this.dnd.on || (e.target as Element).closest('.hit')) return;
    const slot = this.touchSlots.get(e.pointerId);
    if (slot !== undefined) {
      this.touchSlots.delete(e.pointerId);
      this.send({ t: 'touch', kind: 'motion', slot }); // over no window
      this.send({ t: 'touch', kind: 'up', slot });
      return;
    }
    this.send({ t: 'leave' });
    this.send({ t: 'button', button: BTN[e.button] ?? BTN[0], pressed: false });
  }

  // ------------------------------------------------------------ drops from the browser
  // Files from the browser machine's file manager, or text and links from
  // other pages, dragged onto a window: the host runs a drag in WebDE, fed
  // by dragover events; on drop the files are uploaded (and saved on the
  // host), and the app gets their paths.

  private cancelBrowserDrag() {
    if (!this.bdrag.active || this.bdrag.uploading) return;
    this.bdrag.active = false;
    this.bdrag.overId = null;
    this.send({ t: 'drag_cancel' });
  }

  /** Over anything but a window: nothing to drop on. */
  onDocDragOver() {
    if (this.bdrag.active && this.bdrag.overId !== null && !this.bdrag.uploading) {
      this.bdrag.overId = null;
      this.send({ t: 'leave' });
    }
  }

  onDocDrop() { this.cancelBrowserDrag(); }

  onDocDragLeave(e: DragEvent) {
    // Left the page (relatedTarget is null when leaving the document).
    if (!e.relatedTarget) this.cancelBrowserDrag();
  }

  /** Send the files' contents, as binary messages of a kind. */
  protected async upload(kind: number, files: File[]) {
    const total = files.reduce((n, f) => n + f.size, 0);
    if (total > UPLOAD_NOTE) toasts.show(`Uploading ${(total / 1048576).toFixed(0)} MiB…`);
    for (const [idx, f] of files.entries()) {
      const reader = f.stream().getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (let off = 0; off < value.length; off += UPLOAD_CHUNK) {
          const part = value.subarray(off, off + UPLOAD_CHUNK);
          const msg = new Uint8Array(5 + part.length);
          msg[0] = kind;
          new DataView(msg.buffer).setUint32(1, idx, true);
          msg.set(part, 5);
          if (!this.connected) throw new Error('disconnected');
          this.sendBinary(msg);
          // Don't queue the whole file in memory.
          await this.drained();
        }
      }
    }
  }

  private async browserDrop(dt: DataTransfer) {
    const files = filesOf(dt);
    const text = dt.getData('text/plain') || null;
    const uris = dt.getData('text/uri-list') || null;
    this.bdrag.uploading = true;
    try {
      this.send({ t: 'drop_begin', files: files.map((f) => ({ name: f.name })), text, uris });
      await this.upload(DROPPED_FILE, files);
      this.send({ t: 'drop_end' });
      // The host drops at the pointer up to ~650 ms later; keep it still.
      await new Promise((r) => setTimeout(r, DROP_SETTLE));
    } catch (err) {
      reportError('file drop', err);
      toasts.show(`Couldn’t upload the files: ${(err as Error)?.message || err}`, 6000, 'critical');
      this.bdrag.uploading = false;
      this.cancelBrowserDrag();
      return;
    }
    this.bdrag.uploading = false;
    this.bdrag.active = false;
    this.bdrag.overId = null;
  }
}

/** The files dropped or pasted. Folders come as files that can't be read. */
export function filesOf(dt: DataTransfer): File[] {
  const items = [...dt.items].filter((i) => i.kind === 'file');
  const files = items.filter((i) => !i.webkitGetAsEntry?.()?.isDirectory);
  const folders = items.length - files.length;
  if (folders) toasts.show(folders === 1 ? 'Folders can’t be uploaded. Drop the files inside it instead.' : `${folders} folders were skipped, because only files can be uploaded.`);
  return files.map((i) => i.getAsFile()).filter((f): f is File => !!f);
}
