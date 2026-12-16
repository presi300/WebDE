// Session layer 3 of 6: moving and resizing windows, from the title bar,
// the frame, Alt+drag, or an app's request.

import { BTN } from './evdev';
import { Windows } from './windows';
import { effectiveStreamPrefs } from './prefs';
import { kiosk } from '../kiosk';
import { windowPolicy } from './policy';
import { TITLEBAR_H, type Rect, type Size, type Tile, type Win } from './types';
import type { Resize } from '../api';

/** A press becomes a drag once the pointer moves this far (px): less
 * stays a click, so double clicks on title bars work. */
const DRAG_THRESHOLD = 5;
/** The browser's menu for the right button of an Alt+right-drag comes on
 * release on macOS and Windows: kept away this long after. */
const NO_MENU_AFTER = 300;
/** Smallest size a resize makes when the app gives no minimum. */
const MIN_SIZE = { w: 120, h: 60 };
/** After a resize from the left or top, the opposite edge stays put until
 * the app's next geometry, or this long. */
const ANCHOR_HOLD = 1000;
/** Alt+right-drag in the middle third: resize from the bottom-right. */
const BOTTOM_RIGHT = 2 | 8;
/** Resizing when the pointer pauses: the size goes to the app once the
 * pointer has stood still this long (ms). Longer than the small stops of
 * an ordinary drag; short enough to check the layout before letting go. */
const RESIZE_PAUSE = 250;
/** An app that doesn't answer a new size (one that keeps its size sends no
 * new geometry) ends the placeholder after this long (ms). */
const ANSWER_WAIT = 1500;
/** Automatic resizing is live up to this round trip (ms): a wired or good
 * Wi-Fi LAN. Beyond it each size's redraw and full frame arrive late
 * enough that the window visibly trails the pointer. */
const AUTO_LIVE_RTT = 10;

/** Snapping: the pointer this close to a screen edge (px) snaps a window
 * dragged there; within this far of a corner along the edge, to a quarter. */
const SNAP_EDGE = 6;
const SNAP_CORNER = 80;

const isLoopback = (host: string) => host === 'localhost' || host === '[::1]' || /^127\./.test(host);
const sameSize = (a: Size | null, b: Size | null) => !!a && !!b && a.w === b.w && a.h === b.h;

export abstract class Moving extends Windows {
  protected altDrag = false;
  protected pointer = { x: 0, y: 0, id: null as number | null, overId: null as number | null };
  /** The last press came from a finger (not a mouse or pen). */
  lastTouch = false;
  /** A shell move/resize is under way. */
  protected dragging = false;
  /** Alt+drag happened since Alt went down. */
  protected altUsed = false;
  /** Where a window being dragged would snap if let go now (its outline
   * is drawn there), or null. */
  snapPreview: Rect | null = null;
  /** Resizes waiting for their app's answer, by window id. */
  private resizes = new Map<number, { answer: () => void; finish: () => void }>();

  // ------------------------------------------------------------ move / resize

  /** lazy: the drag only starts once the pointer has moved a few pixels;
   * a press and release in place stays a click (so double clicks on title
   * bars work, the app's own included). */
  private dragSession(onMove: (dx: number, dy: number) => void, onEnd: () => void, lazy = false) {
    const shield = document.createElement('div');
    shield.className = 'drag-shield';
    // No browser menu for the right button of a drag (Alt+right-drag);
    // on macOS and Windows it comes on release, so for a moment after.
    const noMenu = (e: Event) => e.preventDefault();
    window.addEventListener('contextmenu', noMenu, true);
    const touch = this.lastTouch;
    const id = this.pointer.id;
    let started = false;
    const begin = () => {
      started = true;
      document.body.appendChild(shield);
      // Pointer capture on a window would swallow events; release it.
      // (A finger's capture stays: its release must still reach the app.)
      if (id !== null && !touch) {
        for (const w of this.wins.values()) {
          if (w.surface?.hit.hasPointerCapture(id)) w.surface.hit.releasePointerCapture(id);
        }
      }
    };
    if (!lazy) begin();
    const start = { x: this.pointer.x, y: this.pointer.y };
    const mine = (e: PointerEvent) => !touch || e.pointerId === id;
    const move = (e: PointerEvent) => {
      if (!mine(e)) return;
      // No button held: the release came first (an app's move request can
      // arrive after it). Don't drag the window along with a free pointer.
      if (!touch && e.buttons === 0) { end(); return; }
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!started) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        begin();
      }
      onMove(dx, dy);
    };
    const up = (e: PointerEvent) => { if (mine(e)) end(); };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      shield.remove();
      setTimeout(() => window.removeEventListener('contextmenu', noMenu, true), NO_MENU_AFTER);
      this.dragging = false;
      // The release went to the shield, not the window: nothing to swallow
      // there any more (a stale flag ate the next click's release, leaving
      // the app with a button held down).
      this.altDrag = false;
      onEnd();
    };
    this.dragging = true;
    // A press while dragging means the release got lost: stop.
    shield.addEventListener('pointerdown', end);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  /** Alt + left button: move; Alt + right button: resize from the edge or
   * corner nearest the pointer (by thirds of the window). */
  altGesture(w: Win, e: PointerEvent | React.PointerEvent) {
    this.notePointer(e);
    this.altUsed = true;
    if (e.button === 0) { this.startMove(w, false); return; }
    const size = this.contentSize(w);
    const top = w.y + (this.hasTitlebar(w) ? TITLEBAR_H : 0);
    const fx = (e.clientX - (this.desktop?.getBoundingClientRect().left || 0) - w.x) / Math.max(1, size.w);
    const fy = (e.clientY - (this.desktop?.getBoundingClientRect().top || 0) - top) / Math.max(1, size.h);
    let edges = (fx < 1 / 3 ? 4 : fx > 2 / 3 ? 8 : 0) | (fy < 1 / 3 ? 1 : fy > 2 / 3 ? 2 : 0);
    if (!edges) edges = BOTTOM_RIGHT;
    this.startResize(w, edges, false);
  }

  /** Where a shell drag starts, and with what. */
  private notePointer(e: { clientX: number; clientY: number; pointerId: number; pointerType: string }) {
    this.pointer.x = e.clientX; this.pointer.y = e.clientY; this.pointer.id = e.pointerId;
    this.lastTouch = e.pointerType === 'touch';
  }

  /** Begin moving from a pointer event in the shell (title bar). */
  beginMove(w: Win, e: { clientX: number; clientY: number; pointerId: number; pointerType: string }) {
    this.notePointer(e);
    this.startMove(w, false);
  }

  beginResize(w: Win, edges: number, e: { clientX: number; clientY: number; pointerId: number; pointerType: string }) {
    this.notePointer(e);
    this.startResize(w, edges, false);
  }

  /** fromClient: the app asked for it (CSD), so it saw a button press that
   * it will never see released unless we send one. */
  protected startMove(w: Win, fromClient: boolean) {
    if (w.fullscreen || this.mobile) {
      if (fromClient && !this.lastTouch) this.send({ t: 'button', button: BTN[0], pressed: false });
      return;
    }
    let ox = w.x, oy = w.y;
    // A maximized or snapped window gets its own size back once the drag
    // really starts (not on the press: that would undo a double click's
    // first half), under the pointer where it was along the title bar.
    let unsnap = (w.maximized || !!w.tiled) && !!w.restore;
    const px = this.pointer.x, py = this.pointer.y;
    const touch = this.lastTouch;
    const snap = this.snapper(w);
    this.dragSession((dx, dy) => {
      if (unsnap && w.restore) {
        unsnap = false;
        const d = this.desktop?.getBoundingClientRect();
        const along = Math.min(1, Math.max(0, (px - (d?.left || 0) - w.x) / Math.max(1, this.contentSize(w).w)));
        const size = w.restore;
        if (w.maximized) this.maximize(w, false);
        else this.tile(w, null);
        ox = px - (d?.left || 0) - size.w * along;
        oy = Math.max(0, py - (d?.top || 0) - TITLEBAR_H / 2);
      }
      w.x = Math.round(ox + dx);
      w.y = Math.round(Math.max(0, oy + dy));
      this.layout(w);
      snap.at(px + dx, py + dy);
    }, () => {
      if (fromClient && !touch) this.send({ t: 'button', button: BTN[0], pressed: false });
      snap.drop();
    }, true);
  }

  /** Snapping for a window being dragged: `at` (page pixels) outlines where
   * it would go, `drop` puts it there (`cancel` doesn't). */
  private snapper(w: Win) {
    const snapping = w.kind === 'toplevel' || w.kind === 'web' ? windowPolicy().snapping?.() ?? true : false;
    let zone: Tile | 'max' | null = null;
    const setZone = (z: Tile | 'max' | null) => {
      if (z === zone) return;
      zone = z;
      this.snapPreview = !z ? null : z === 'max' ? (windowPolicy().maximizedArea?.(w, this.desktopInfo) ?? this.workArea) : this.tileRect(w, z);
      this.changed();
    };
    return {
      at: (x: number, y: number) => { if (snapping) setZone(this.snapZone(x, y)); },
      drop: () => {
        const z = zone;
        setZone(null);
        if (z === 'max') this.maximize(w, true);
        else if (z) this.tile(w, z);
      },
      cancel: () => setZone(null),
    };
  }

  /** The window that goes with an app's drag and drop (a browser tab pulled
   * out of its window), and how it ends. */
  private carried: { w: Win; end: () => void } | null = null;

  /** An app's drag takes this window along, held at `at` (from the corner
   * of its content), until the drag ends (`dropCarried`). The pointer's
   * events go to what's below it (see `Win.carried`). */
  protected dragWindow(w: Win, at: { x: number; y: number }) {
    this.dropCarried();
    if (this.mobile || w.fullscreen) return;
    if (w.maximized) this.maximize(w, false);
    else if (w.tiled) this.tile(w, null);
    if (this.focusedId !== w.id) this.focus(w.id);
    w.carried = true;
    w.centerOn = undefined;
    const snap = this.snapper(w);
    const place = (x: number, y: number) => {
      const d = this.desktop?.getBoundingClientRect();
      w.x = Math.round(x - (d?.left || 0) - at.x);
      w.y = Math.round(Math.max(0, y - (d?.top || 0) - at.y - (this.hasTitlebar(w) ? TITLEBAR_H : 0)));
      this.layout(w);
    };
    const move = (e: PointerEvent) => {
      if (this.wins.get(w.id) !== w) { this.dropCarried(); return; }
      place(e.clientX, e.clientY);
      snap.at(e.clientX, e.clientY);
    };
    window.addEventListener('pointermove', move, true);
    this.carried = {
      w,
      end: () => {
        window.removeEventListener('pointermove', move, true);
        w.carried = false;
        // Put back into a tab bar meanwhile: it's gone.
        if (this.wins.get(w.id) !== w) { snap.cancel(); return; }
        snap.drop();
        this.layout(w);
      },
    };
    place(this.pointer.x, this.pointer.y);
  }

  protected dropCarried() {
    const c = this.carried;
    this.carried = null;
    c?.end();
  }

  /** Where a window dragged with the pointer here (page pixels) snaps:
   * the top edge maximizes, a side edge snaps to that half, near a corner
   * to that quarter. */
  private snapZone(cx: number, cy: number): Tile | 'max' | null {
    const d = this.desktop?.getBoundingClientRect();
    if (!d) return null;
    const x = cx - d.left, y = cy - d.top, a = this.workArea;
    const left = x <= a.x + SNAP_EDGE, right = x >= a.x + a.w - SNAP_EDGE;
    const top = y <= a.y + SNAP_EDGE, bottom = y >= a.y + a.h - SNAP_EDGE;
    const nearTop = y <= a.y + SNAP_CORNER, nearBottom = y >= a.y + a.h - SNAP_CORNER;
    const nearLeft = x <= a.x + SNAP_CORNER, nearRight = x >= a.x + a.w - SNAP_CORNER;
    if (left || right) {
      const side = left ? 'left' : 'right';
      return nearTop ? `top-${side}` : nearBottom ? `bottom-${side}` : side;
    }
    if (top) return nearLeft ? 'top-left' : nearRight ? 'top-right' : 'max';
    if (bottom && (nearLeft || nearRight)) return nearLeft ? 'bottom-left' : 'bottom-right';
    return null;
  }

  /** When a resize tells the app its new size: the setting, or for
   * "automatic", live where frames come back fast. */
  protected resizeMode(w: Win): Exclude<Resize, 'auto'> {
    // Shell windows cost nothing to redraw.
    if (w.kind === 'web') return 'live';
    const set = effectiveStreamPrefs()?.resize || 'auto';
    if (set !== 'auto') return set;
    if (kiosk || isLoopback(location.hostname)) return 'live';
    const n = this.net;
    return n && !n.congested && n.rtt_ms <= AUTO_LIVE_RTT ? 'live' : 'pause';
  }

  protected resizeAnswered(w: Win) {
    this.resizes.get(w.id)?.answer();
  }

  // xdg_toplevel resize edges: top=1 bottom=2 left=4 right=8
  protected startResize(w: Win, edges: number, fromClient: boolean) {
    // A snapped window resized is no longer snapped (it stays where it is).
    if (w.tiled && !w.fullscreen) { w.tiled = null; w.sizeOverride = null; w.restore = undefined; }
    if (w.maximized || w.fullscreen || this.mobile) {
      if (fromClient && !this.lastTouch) this.send({ t: 'button', button: BTN[0], pressed: false });
      return;
    }
    // A resize of this window still waiting for its answer ends now.
    this.resizes.get(w.id)?.finish();
    const o = { x: w.x, y: w.y, w: w.geo?.w || w.bw, h: w.geo?.h || w.bh };
    // Respect the client's size limits (0 = none).
    const lim = w.limits || { minW: 0, minH: 0, maxW: 0, maxH: 0 };
    const clampW = (v: number) => Math.min(lim.maxW || Infinity, Math.max(lim.minW || MIN_SIZE.w, v));
    const clampH = (v: number) => Math.min(lim.maxH || Infinity, Math.max(lim.minH || MIN_SIZE.h, v));
    w.anchor = w.kind === 'web' ? null : { edges, right: o.x + o.w, bottom: o.y + o.h, active: true };
    const touch = this.lastTouch;
    const mode = this.resizeMode(w);
    const configure = (size: Size) => {
      if (w.kind !== 'web') this.send({ t: 'configure', id: w.id, ...size, maximized: false });
    };

    // Live: every size, at most once per animation frame.
    let pending: Size | null = null;
    const flush = () => {
      if (pending) configure(pending);
      pending = null;
    };

    // Otherwise: the size the app has drawn, the size last sent, and
    // whether that's still unanswered.
    let drawn: Size | null = { w: o.w, h: o.h };
    let sent: Size | null = null;
    let waiting = false;
    let released = false;
    let pauseTimer = 0, answerTimer = 0;
    const alive = () => this.wins.get(w.id) === w;
    const finish = () => {
      this.resizes.delete(w.id);
      clearTimeout(pauseTimer);
      clearTimeout(answerTimer);
      if (!alive()) return;
      w.preview = false;
      if (w.anchor) {
        w.anchor.active = false; // cleared by the next geometry update…
        setTimeout(() => { if (w.anchor && !w.anchor.active) w.anchor = null; }, ANCHOR_HOLD); // …or soon
      }
      // (A maximize meanwhile has its own size.)
      if (!w.maximized && !w.fullscreen) w.sizeOverride = null;
      this.layout(w);
    };
    const answer = () => {
      if (!waiting) return;
      waiting = false;
      clearTimeout(answerTimer);
      drawn = sent;
      if (released) { finish(); return; }
      if (!alive()) return;
      w.preview = !sameSize(drawn, w.sizeOverride);
      this.layout(w);
    };
    /** Send the size shown, unless the app has it already. */
    const sendShown = () => {
      clearTimeout(pauseTimer);
      const shown = w.sizeOverride;
      if (!shown || sameSize(shown, sent)) return false;
      sent = { ...shown };
      waiting = true;
      configure(sent);
      clearTimeout(answerTimer);
      answerTimer = window.setTimeout(answer, ANSWER_WAIT);
      return true;
    };
    if (mode !== 'live') this.resizes.set(w.id, { answer, finish });

    this.dragSession((dx, dy) => {
      let { x, y, w: nw, h: nh } = o;
      if (edges & 8) nw = o.w + dx;
      if (edges & 2) nh = o.h + dy;
      if (edges & 4) nw = o.w - dx;
      if (edges & 1) nh = o.h - dy;
      // Whole pixels: pointer coordinates are fractional when zoomed.
      nw = Math.round(clampW(nw));
      nh = Math.round(clampH(nh));
      if (edges & 4) x = o.x + o.w - nw;
      if (edges & 1) y = o.y + o.h - nh;
      w.x = x; w.y = y;
      w.sizeOverride = { w: nw, h: nh };
      if (w.kind === 'web') w.geo = { x: 0, y: 0, w: nw, h: nh };
      if (mode === 'live') {
        // The old buffer stays visible (cropped) until the client
        // delivers one at the new size.
        this.layout(w);
        if (!pending) requestAnimationFrame(flush);
        pending = { w: nw, h: nh };
        return;
      }
      w.preview = !sameSize(drawn, w.sizeOverride);
      this.layout(w);
      clearTimeout(pauseTimer);
      if (mode === 'pause') pauseTimer = window.setTimeout(sendShown, RESIZE_PAUSE);
    }, () => {
      if (mode === 'live') {
        flush();
        finish();
      } else {
        released = true;
        // The window keeps the size shown until the app answers it.
        if (!sendShown() && !waiting) finish();
      }
      if (fromClient && !touch) this.send({ t: 'button', button: BTN[0], pressed: false });
    });
  }
}
