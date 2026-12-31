// Session layer 2 of 6: windows. The desktop area, each window's state
// and surface, focus and stacking, maximize/fullscreen/minimize, the
// mobile layout, cursors, and keeping the host up to date (positions,
// what can be seen, how windows are shown for the next tab).

import type { Resize } from '../api';
import { enterFullscreen } from '../fullscreen';
import { toasts } from '../store';
import { outputScale } from './prefs';
import { cursors } from '../cursors';
import { Connection } from './connection';
import { goToOwnTab } from './ownTab';
import { animationsOn, keysink } from './page';
import { shellHasKeyboard, windowPolicy, type DesktopInfo } from './policy';
import { TILE_EDGES, TITLEBAR_H, type FileDialogReq, type Rect, type Size, type Tile, type Win, type WinKind } from './types';

/** The browser leaves full screen this long after the last window did, in ms.
 * A game that's switched to (Alt+Tab) often leaves full screen and is back in
 * it a few tenths of a second later. */
const FS_LEAVE_DELAY = 800;

/** Apps hear of the desktop's new size once it has held still this long, in
 * ms, unless resizing is live (`resizeMode`). Each size is a full picture. */
const DESKTOP_PAUSE = 150;
/** A browser in full screen slides its own bar in when the pointer gets to
 * the top edge (on a Mac, the menu bar), and out again soon: the desktop is
 * this much lower for a moment, at most. Not worth two resizes of every
 * maximized window, so it's to last this long. (It was a full picture for
 * each step of the slide, 13 in half a second: switching windows with a bar
 * at the top was choppy.) */
const PEEK = 80;
const PEEK_PAUSE = 700;

/** Size a window gets back when it never had one of its own (restored
 * from maximized or fullscreen before its first frame). */
const FALLBACK_SIZE = { w: 640, h: 480 };
/** The work area (what layer surfaces' exclusive zones leave) is never
 * smaller than this, whatever an app's bar claims. */
const MIN_WORK = 100;
/** New windows cascade: each one CASCADE_STEP down and right of the last,
 * wrapping within CASCADE_SPAN, starting at CASCADE_START. */
const CASCADE_START = { x: 60, y: 30 };
const CASCADE_STEP = 32;
const CASCADE_SPAN = { x: 320, y: 220 };
/** An X11 app's own position is honoured if at least this much of it is
 * on screen; a restored window keeps this much of itself on screen. */
const ON_SCREEN = 50;
const KEEP_ON_SCREEN = { x: 80, y: 40 };
/** Web windows open with at least this much desktop around them. */
const WEB_MARGIN = 40;
/** How windows are shown here is sent to the host in batches, at most
 * this often (see noteWm). */
const WM_BATCH = 400;
/** A closing window's copy is removed after CLOSE_FADE ms (its fade in
 * styles.css, `.window.closing`, is a little shorter); its frames are
 * dropped once it's gone. */
const CLOSE_FADE = 200;
const CLOSE_DROP = 250;
/** focusApp: windows are still arriving right after attaching: look
 * FOCUS_TRIES times, FOCUS_RETRY ms apart, then focus after FOCUS_SETTLE
 * (once the host's own idea of focus has arrived). */
const FOCUS_TRIES = 16;
const FOCUS_RETRY = 300;
const FOCUS_SETTLE = 150;

/** Sizes are rounded up unless they're this close to the whole number
 * below (the browser lays out in 64ths of a pixel). */
const ROUNDING = 0.02;

/** A page at a fractional scale isn't a whole number of pixels wide. Apps
 * need one, so they get the next one up: rounded down, the wallpaper shows
 * along the edge. (The part past the edge is clipped.) */
const roundUp = (px: number) => Math.ceil(px - ROUNDING);

/** An element's inner size in whole pixels, rounded up (clientWidth rounds
 * to the nearest). Zoomed or moved by a transform, it stays the same. */
function wholeSize(el: HTMLElement | null, side: 'width' | 'height'): number {
  if (!el) return 0;
  const whole = side === 'width' ? el.clientWidth : el.clientHeight;
  // Without its padding, or 'auto' while hidden: then clientWidth it is.
  const exact = parseFloat(getComputedStyle(el)[side]);
  return whole && Math.abs(exact - whole) < 1 ? roundUp(exact) : whole;
}

let nextWebId = -1;

/** Most virtual desktops a session keeps. */
const MAX_DESKS = 20;

export abstract class Windows extends Connection {
  protected desktop: HTMLElement | null = null;
  private resizeObs: ResizeObserver | null = null;
  protected zTop = 10;
  private cascade = 0;
  private outputTimer = 0;
  private outputFrame = 0;
  /** Virtual desktops: how many there are and which is shown (0 first).
   * A window is on one (`w.desk`) or on every one (-1). Kept by the
   * session for the next page. */
  desks = { count: 1, current: 0 };
  /** Mobile: what covers the apps (the home screen's app grid, or the
   * switcher), if anything. */
  overlay: 'home' | 'switcher' | null = null;

  // From later layers.
  protected abstract attachInput(w: Win): void;
  /** A window's new geometry arrived (its app answered a size). */
  protected abstract resizeAnswered(w: Win): void;
  abstract releaseKeys(): void;
  abstract freeMouse(): void;
  protected abstract readonly lockWin: Win | null;
  protected abstract resizeMode(w: Win): Exclude<Resize, 'auto'>;
  abstract showKeyboard(on: boolean, auto?: boolean): void;

  // ------------------------------------------------------------ desktop

  /** The element its windows live in; null before it's shown. */
  get desktopElement(): HTMLElement | null { return this.desktop; }

  /** The element windows live in (React gives it once mounted). */
  setDesktop(el: HTMLElement | null) {
    if (el === this.desktop) return;
    this.resizeObs?.disconnect();
    this.desktop = el;
    if (!el) return;
    let fitted: Size | null = null;
    this.resizeObs = new ResizeObserver(() => {
      if (!el.clientWidth || !el.clientHeight) return; // hidden
      cancelAnimationFrame(this.outputFrame);
      clearTimeout(this.outputTimer);
      const live = [...this.wins.values()].filter((w) => this.resizeMode(w) === 'live');
      const all = () => {
        if (fitted?.w === this.width && fitted.h === this.height) return; // undone meanwhile
        fitted = { w: this.width, h: this.height };
        this.sendOutput();
        this.fitWindows([...this.wins.values()]);
      };
      // (The first time it only says how big the desktop is.)
      if (!fitted || live.length === this.wins.size) {
        this.outputFrame = requestAnimationFrame(all);
        return;
      }
      this.outputFrame = requestAnimationFrame(() => this.fitWindows(live));
      const peek = fitted.w === this.width && Math.abs(fitted.h - this.height) <= PEEK;
      this.outputTimer = window.setTimeout(all, peek && !this.mobile ? PEEK_PAUSE : DESKTOP_PAUSE);
    });
    this.resizeObs.observe(el);
    this.sendOutput();
  }

  /** Fit windows to the desktop's size. */
  private fitWindows(wins: Win[]) {
    for (const w of wins) {
      if (w.inOwnTab) continue;
      if (this.isOwn(w)) this.fillTab(w);
      else if (w.fullscreen) this.setFullscreen(w, true);
      else if (w.maximized) this.maximize(w, true);
      else if (w.tiled && !this.mobile) this.tile(w, w.tiled);
      else if (this.mobile && w.kind === 'toplevel') this.placeMobile(w);
      else this.fitDesktop(w);
    }
  }

  /** Desktop area minus layer surfaces' exclusive zones (host's word). */
  work: Rect | null = null;

  get workArea(): Rect {
    const W = this.width, H = this.height, a = this.work;
    if (!a || this.mobile) return { x: 0, y: 0, w: W, h: H };
    const x = Math.max(0, Math.min(a.x, W - MIN_WORK)), y = Math.max(0, Math.min(a.y, H - MIN_WORK));
    return { x, y, w: Math.max(MIN_WORK, Math.min(a.w, W - x)), h: Math.max(MIN_WORK, Math.min(a.h, H - y)) };
  }

  /** What the shell's window policy hooks are told (see policy.ts). */
  get desktopInfo(): DesktopInfo {
    return { width: this.width, height: this.height, workArea: this.workArea, mobile: this.mobile };
  }

  get width() { return wholeSize(this.desktop, 'width') || window.innerWidth; }
  get height() { return wholeSize(this.desktop, 'height') || window.innerHeight; }

  sendOutput() {
    if (!this.desktop || !this.desktop.clientWidth) return;
    const full = this.fullscreenSize;
    this.send({ t: 'output', w: this.width, h: this.height, scale: outputScale(), full: [full.w, full.h] });
  }

  /** What a full-screen window fills: never less than the desktop. */
  private get fullscreenSize(): { w: number; h: number } {
    const s = this.mobile ? undefined : windowPolicy().fullscreenSize?.();
    return { w: Math.max(this.width, roundUp(s?.w || 0)), h: Math.max(this.height, roundUp(s?.h || 0)) };
  }


  protected onGeometry(w: Win, m: any) {
    w.geo = { x: m.x, y: m.y, w: m.w, h: m.h };
    w.surf = { w: m.sw, h: m.sh };
    w.input = { x: m.ix, y: m.iy, w: m.iw, h: m.ih };
    w.limits = { minW: m.min_w, minH: m.min_h, maxW: m.max_w, maxH: m.max_h };
    // After a resize from the left/top edge, keep the opposite edge where
    // it was using the size the client actually chose.
    if (w.anchor) {
      if (w.anchor.edges & 4) w.x = w.anchor.right - m.w;
      if (w.anchor.edges & 1) w.y = w.anchor.bottom - m.h;
      if (!w.anchor.active) w.anchor = null;
    }
    this.resizeAnswered(w);
    if (this.mobile && w.parent && !w.maximized && !w.fullscreen) {
      w.centerOn = null;
      this.placeMobile(w);
    }
    if (this.mobile && w.maximized && !w.fullscreen && w.kind === 'toplevel') this.fillScreen(w);
    if (w.fitPending) { w.fitPending = false; this.fitDesktop(w); }
    // Dialogs: centre on the parent once their size is known.
    if (w.centerOn) {
      const p = this.wins.get(w.centerOn);
      w.centerOn = null;
      if (p && p.geo && !w.maximized) {
        const pt = p.ssd ? TITLEBAR_H : 0, t = w.ssd ? TITLEBAR_H : 0;
        w.x = Math.round(p.x + (p.geo.w - m.w) / 2);
        w.y = Math.round(p.y + pt + (p.geo.h - m.h) / 2 - t);
        w.x = Math.max(0, Math.min(w.x, this.width - m.w));
        w.y = Math.max(0, Math.min(w.y, this.height - m.h - t));
      }
    }
    this.layout(w);
  }

  // ------------------------------------------------------------ cursors

  private cursorName = 'default';
  protected setCursor(css: string) {
    // Named cursors come from the cursor theme, if one is chosen.
    this.cursorName = css;
    this.desktop?.style.setProperty('--app-cursor', css.startsWith('url(') ? css : cursors.css(css));
  }

  /** The cursor theme changed (or its image arrived). */
  refreshCursor() {
    if (!this.cursorName.startsWith('url(')) this.setCursor(this.cursorName);
  }

  private cursorCanvas = document.createElement('canvas');
  /** A client-drawn cursor: u8 2 | u32 w | u32 h | i32 hx | i32 hy | RGBA */
  protected onCursor(buf: ArrayBuffer) {
    const dv = new DataView(buf);
    const [cw, ch] = [dv.getUint32(1, true), dv.getUint32(5, true)];
    const [hx, hy] = [dv.getInt32(9, true), dv.getInt32(13, true)];
    if (!cw || !ch) { this.setCursor('none'); return; }
    const c = this.cursorCanvas;
    c.width = cw;
    c.height = ch;
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(buf, 17, cw * ch * 4), cw, ch), 0, 0);
    const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, v));
    this.setCursor(`url(${c.toDataURL()}) ${clamp(hx, cw)} ${clamp(hy, ch)}, default`);
  }

  // ------------------------------------------------------------ windows

  private baseWin(id: number, kind: WinKind): Win {
    return {
      id, kind, title: '', x: 0, y: 0, z: 0, desk: this.desks.current, maximized: false, fullscreen: false, minimized: false, sizeOverride: null,
      ssd: true, geo: null, surf: null, input: null, bw: 0, bh: 0, bell: 0,
    };
  }

  private makeSurface(w: Win) {
    const clip = document.createElement('div');
    clip.className = 'clip';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 0;
    // The worker draws into it.
    const off = canvas.transferControlToOffscreen();
    this.worker.postMessage({ t: 'canvas', id: w.id, canvas: off }, [off]);
    // Input goes to a separate element covering the client's input region,
    // so e.g. invisible CSD shadows don't swallow clicks for windows below.
    const hit = document.createElement('div');
    hit.className = 'hit';
    clip.append(canvas, hit);
    w.surface = { clip, canvas, hit };
    this.attachInput(w);
  }

  private cascadePos() {
    const p = { x: CASCADE_START.x + (this.cascade * CASCADE_STEP) % CASCADE_SPAN.x, y: CASCADE_START.y + (this.cascade * CASCADE_STEP) % CASCADE_SPAN.y };
    this.cascade++;
    return p;
  }

  /** The session announces all its windows again after a lost connection.
   * Until each has drawn, what's on screen of it stays. */
  protected lostWindows(back: boolean) {
    this.keyLayer = null;
    for (const w of [...this.wins.values()]) {
      if (w.kind === 'web') continue;
      // (Menus have closed when it's back.)
      if (back && (w.kind === 'toplevel' || w.kind === 'layer')) w.stale = true;
      else this.destroyWin(w.id);
    }
  }

  /** All are announced: those that weren't closed meanwhile. */
  protected windowsAnnounced() {
    for (const w of [...this.wins.values()]) if (w.stale) this.destroyWin(w.id);
  }

  /** The window `id` is announced: the one there was from before the
   * connection was lost, if it's that. */
  private before(id: number): Win | null {
    const old = this.wins.get(id);
    if (old?.stale) return old;
    if (old) this.destroyWin(id);
    return null;
  }

  /** `w` looks like `old`, which it takes the place of, until it has drawn. */
  private lookLike(w: Win, old: Win | null) {
    if (!old || !old.surface || !w.surface || old.inOwnTab) return;
    const { geo, surf, input, bw, bh, icon } = old;
    Object.assign(w, { geo, surf, input, bw, bh, icon });
    // (Lost again before it drew: still the one from then.)
    const { still } = old.surface;
    w.surface.still = still?.isConnected ? still : old.surface.canvas;
    w.surface.clip.prepend(w.surface.still);
  }

  protected newToplevel(m: any) {
    const old = this.before(m.id);
    const w = this.baseWin(m.id, 'toplevel');
    Object.assign(w, this.cascadePos(), { title: m.title || m.app_id || 'untitled', appId: m.app_id, ssd: m.ssd, x11: !!m.x11 });
    if (m.parent && this.wins.has(m.parent)) {
      w.parent = m.parent;
      if (!m.x11) w.centerOn = m.parent;
      // Dialogs go where their window is.
      w.desk = this.wins.get(m.parent)!.desk;
    }
    // X11 apps may ask for a position (m.x/m.y = content origin); honour
    // it if it's on screen, otherwise cascade.
    const ownPlace = m.x11 && (m.x || m.y) && m.x < this.width - ON_SCREEN && m.y < this.height - ON_SCREEN;
    if (ownPlace) {
      w.x = Math.max(0, m.x);
      w.y = Math.max(0, m.y - (m.ssd ? TITLEBAR_H : 0));
    }
    // Shown in a tab before (this one reconnecting, or another): as it was
    // there, kept on this screen.
    const st = !this.mobile && m.wm && typeof m.wm === 'object' ? m.wm : null;
    const place = windowPolicy().place;
    if (place && !ownPlace && !st && !this.mobile) {
      const cascaded = { x: w.x, y: w.y };
      const p = place(w, this.desktopInfo, () => ({ ...cascaded }));
      if (p && isFinite(p.x) && isFinite(p.y)) { w.x = Math.round(p.x); w.y = Math.round(p.y); }
    }
    if (st) {
      const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
      w.x = Math.max(0, Math.min(num(st.x, w.x), this.width - KEEP_ON_SCREEN.x));
      w.y = Math.max(0, Math.min(num(st.y, w.y), this.height - KEEP_ON_SCREEN.y));
      w.z = num(st.z, 0);
      this.zTop = Math.max(this.zTop, w.z);
      const desk = num(st.desk, w.desk);
      w.desk = desk < 0 ? -1 : Math.floor(desk);
      // (A desktop it was on that the session forgot: there again.)
      if (w.desk >= this.desks.count) this.desks.count = w.desk + 1;
      w.centerOn = undefined;
      // It may have been sized for a bigger screen.
      w.fitPending = true;
    }
    this.makeSurface(w);
    this.lookLike(w, old);
    this.wins.set(w.id, w);
    if (this.isOwn(w)) {
      w.askedFull = !!m.fullscreen;
      this.fillTab(w);
      this.focus(w.id);
      return;
    }
    if (m.own_tab) {
      w.restore = st?.restore;
      const size = st?.fs ? st.fsRestore : null;
      if (size) { w.x = size.x; w.y = size.y; }
      w.minimized = !!st?.min;
      this.leaveForTab(w, { size, maximized: !!(size ?? { maximized: st?.max }).maximized, tiled: (size ? size.tiled : st?.tile) || null });
      return;
    }
    this.layout(w);
    // A restored window isn't focused on arrival (that would move focus to
    // whichever came last): the host says which one has it. (One without
    // a place in the stack is an app's own, opened anew: it has only its
    // old place and size.)
    if (!st || st.z === undefined) this.focusUnasked(w.id);
    // Asked for before it was shown (games often start fullscreen).
    if (m.fullscreen || st?.fs) this.setFullscreen(w, true);
    else if (st ? st.max : m.maximized || (this.mobile && !w.parent)) this.maximize(w, true);
    else if (st?.tile && st.tile in TILE_EDGES) this.tile(w, st.tile);
    if (st?.restore) w.restore = st.restore;
    if (st?.fsRestore && w.fullscreen) w.fsRestore = st.fsRestore;
    if (st?.min) this.minimize(w, true);
    if (this.mobile) this.setOverlay(null);
  }

  /** Windows whose state changed since it was last sent to the host. */
  private wmDirty = new Set<number>();
  private wmTimer = 0;

  /** Keep the host up to date on how a window is shown here, so the next
   * tab can show it the same way (sent in batches). */
  private noteWm(w: Win) {
    if (w.kind !== 'toplevel' || this.mobile || this.ownWindow !== null) return;
    this.wmDirty.add(w.id);
    if (this.wmTimer) return;
    this.wmTimer = window.setTimeout(this.sendWm, WM_BATCH);
    // A reload or a closed tab must not lose the last batch.
    window.addEventListener('pagehide', this.sendWm, { once: true });
  }

  private sendWm = () => {
    window.clearTimeout(this.wmTimer);
    window.removeEventListener('pagehide', this.sendWm);
    this.wmTimer = 0;
    for (const id of this.wmDirty) {
      const x = this.wins.get(id);
      if (!x) continue;
      this.send({ t: 'wm', id, s: { x: Math.round(x.x), y: Math.round(x.y), z: x.z, desk: x.desk, min: x.minimized, max: x.maximized, tile: x.tiled || undefined, fs: x.fullscreen, restore: x.restore, fsRestore: x.fsRestore } });
    }
    this.wmDirty.clear();
  };

  protected newPopup(m: any) {
    if (this.wins.has(m.id)) this.destroyWin(m.id);
    const w = this.baseWin(m.id, 'popup');
    Object.assign(w, { parent: m.parent, px: m.x, py: m.y, ssd: false });
    this.makeSurface(w);
    this.wins.set(w.id, w);
    this.layout(w);
  }

  /** X11 override-redirect window (menu, tooltip, dropdown): the app places
   * it itself, in desktop coordinates. */
  protected newOverride(m: any) {
    if (this.wins.has(m.id)) this.destroyWin(m.id);
    const w = this.baseWin(m.id, 'override');
    Object.assign(w, { ox: m.x, oy: m.y, ssd: false });
    this.makeSurface(w);
    this.wins.set(w.id, w);
    this.layout(w);
  }

  /** A layer surface (wlr-layer-shell): the host places it. */
  protected newLayer(m: any) {
    const old = this.before(m.id);
    const w = this.baseWin(m.id, 'layer');
    Object.assign(w, { ox: m.x, oy: m.y, layer: m.layer, keyboard: m.keyboard, title: m.namespace || '', ssd: false });
    this.makeSurface(w);
    this.lookLike(w, old);
    this.wins.set(w.id, w);
    this.layout(w);
    // A launcher and the like: it has the keyboard while it's shown.
    if (m.keyboard === 'exclusive' && m.layer >= 2) this.setKeyLayer(w.id);
  }

  /** A layer surface that has the keyboard (keys go to the host even
   * with no window focused). */
  protected keyLayer: number | null = null;

  protected setKeyLayer(id: number | null) {
    this.keyLayer = id;
    if (id !== null) keysink().focus({ preventScroll: true });
  }

  /** A shell window (settings and the like) managed like an app window. One
   * per `app`, brought forward if it's open; with `another`, a new one. */
  openWeb(app: string, title: string, size: Size, props?: Record<string, unknown>, { another = false } = {}) {
    const existing = !another && [...this.wins.values()].find((w) => w.kind === 'web' && w.web?.app === app);
    if (existing) {
      if (props) existing.web = { app, props };
      // Opened again: here, on the desktop shown.
      if (!this.onDesk(existing)) existing.desk = this.desks.current;
      this.focus(existing.id);
      return existing;
    }
    const w = this.baseWin(nextWebId--, 'web');
    const sw = Math.min(size.w, this.width - WEB_MARGIN), sh = Math.min(size.h, this.height - TITLEBAR_H - WEB_MARGIN);
    Object.assign(w, {
      title, web: { app, props },
      x: Math.max(0, Math.round((this.width - sw) / 2)), y: Math.max(0, Math.round((this.height - sh - TITLEBAR_H) / 2)),
      geo: { x: 0, y: 0, w: sw, h: sh },
    });
    this.wins.set(w.id, w);
    this.focus(w.id);
    if (this.mobile) { this.maximize(w, true); this.setOverlay(null); }
    return w;
  }

  close(w: Win) {
    if (w.kind === 'web') {
      if (w.mayClose?.() === false) this.focus(w.id); // (it asks there)
      else this.destroyWin(w.id);
    } else this.send({ t: 'close', id: w.id });
  }

  protected destroyWin(id: number) {
    const w = this.wins.get(id);
    if (!w) return;
    if (this.keyLayer === id) this.keyLayer = null;
    // Child popups go with their parent.
    for (const c of [...this.wins.values()]) if (c.kind === 'popup' && c.parent === id) this.destroyWin(c.id);
    const ghost = this.closingGhost(w);
    if (!ghost) w.surface?.clip.remove();
    if (w.icon) URL.revokeObjectURL(w.icon);
    this.wins.delete(id);
    // (The closing animation still shows the last frame.)
    if (w.kind !== 'web') setTimeout(() => this.worker.postMessage({ t: 'drop', id }), ghost ? CLOSE_DROP : 0);
    if (this.focusedId === id) {
      this.focusedId = null;
      const next = [...this.wins.values()].filter((x) => (x.kind === 'toplevel' || x.kind === 'web') && !x.minimized && !x.inOwnTab && this.onDesk(x))
        .sort((a, b) => b.z - a.z)[0];
      if (next) this.focusUnasked(next.id);
      else this.send({ t: 'focus', id: null });
    }
    this.changed();
  }

  /** A copy of a closing window that fades out where it was (React
   * removes the real one). Its surface moves into the copy: the canvas
   * keeps showing the last frame. */
  private closingGhost(w: Win) {
    if ((w.kind !== 'toplevel' && w.kind !== 'web') || w.minimized || !this.isActive || !animationsOn()) return null;
    const el = this.desktop?.querySelector(`.window[data-id="${w.id}"]`) as HTMLElement | null;
    if (!el || !el.parentNode) return null;
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.removeAttribute('data-id');
    ghost.classList.add('closing');
    const host = ghost.querySelector('.surface-host');
    if (host && w.surface) host.replaceChildren(w.surface.clip);
    else w.surface?.clip.remove();
    ghost.style.pointerEvents = 'none';
    el.parentNode.insertBefore(ghost, el.nextSibling);
    setTimeout(() => { ghost.remove(); w.surface?.clip.remove(); }, CLOSE_FADE);
    return ghost;
  }

  /** Popups whose parent is `id` (React renders them inside it). */
  popupsOf(id: number): Win[] {
    return [...this.wins.values()].filter((w) => w.kind === 'popup' && w.parent === id);
  }

  /** Apply a window's state: its surface layout here, the rest through React. */
  layout(w: Win) {
    const s = w.surface;
    if (s) {
      // All in CSS px (= Wayland logical px). The canvas holds device pixels.
      const surf = w.surf || { w: w.bw / outputScale(), h: w.bh / outputScale() };
      const geo = w.geo || { x: 0, y: 0, ...surf };
      const input = w.input || { x: 0, y: 0, ...surf };
      // A resize placeholder: the last frame stretched to the size shown.
      const o = w.preview && w.sizeOverride;
      const sx = o && geo.w ? o.w / geo.w : 1, sy = o && geo.h ? o.h / geo.h : 1;
      Object.assign(s.canvas.style, { left: `${-geo.x * sx}px`, top: `${-geo.y * sy}px`, width: `${surf.w * sx}px`, height: `${surf.h * sy}px` });
      // The worker enlarges a game to the screen's own pixels.
      const px = (v: number) => (w.fullscreen ? Math.round(v * devicePixelRatio) : 0);
      const fills = { w: px(surf.w), h: px(surf.h) };
      if (fills.w !== (s.fills?.w ?? 0) || fills.h !== (s.fills?.h ?? 0)) {
        s.fills = fills;
        this.worker.postMessage({ t: 'fills', id: w.id, ...fills });
      }
      Object.assign(s.hit.style, { left: `${input.x - geo.x}px`, top: `${input.y - geo.y}px`, width: `${input.w}px`, height: `${input.h}px` });
    }
    if (w.kind === 'toplevel' && !w.inOwnTab) {
      // Let the host know where the window is, so it can keep popups on
      // screen. (Content origin = geometry origin.)
      const inset = this.fullscreenInset(w);
      const px = Math.round(w.x + inset.x), py = Math.round(w.y + inset.y + (this.hasTitlebar(w) ? TITLEBAR_H : 0));
      if (px !== w.sentX || py !== w.sentY) {
        w.sentX = px; w.sentY = py;
        this.send({ t: 'position', id: w.id, x: px, y: py });
      }
      this.noteWm(w);
    }
    this.changed();
  }

  /** Size of a window's content box. */
  contentSize(w: Win): Size {
    if (w.sizeOverride) {
      // Mobile: an app that can't be as small as the screen keeps its
      // size (and is shown scaled down, see fitScale).
      const o = w.sizeOverride, g = w.geo;
      if (this.mobile && g && !w.anchor && (g.w > o.w || g.h > o.h)) return { w: Math.max(o.w, g.w), h: Math.max(o.h, g.h) };
      return o;
    }
    if (w.geo) return { w: w.geo.w, h: w.geo.h };
    const surf = w.surf || { w: w.bw / outputScale(), h: w.bh / outputScale() };
    return surf;
  }

  /** What's left on each side of a full-screen window smaller than its
   * content box: it's shown in the middle, on black, as Wayland has it.
   * (Wine's are up to 15 pixels smaller: SCREEN_STEP in viewers.rs.) In
   * whole pixels of the screen, so its picture stays sharp. */
  fullscreenInset(w: Win): { x: number; y: number } {
    const box = w.sizeOverride, full = this.isOwn(w) ? w.askedFull : w.fullscreen;
    if (!full || !box || !w.geo || w.preview || w.kind !== 'toplevel') return { x: 0, y: 0 };
    const half = (room: number) => Math.max(0, Math.floor(room * devicePixelRatio / 2) / devicePixelRatio);
    return { x: half(box.w - w.geo.w), y: half(box.h - w.geo.h) };
  }

  /** To the front, with its dialogs above it as they were. */
  private raise(w: Win) {
    w.z = ++this.zTop;
    const dialogs = [...this.wins.values()].filter((d) => d.kind === 'toplevel' && d.parent === w.id && d.z < w.z);
    for (const d of dialogs.sort((a, b) => a.z - b.z)) { this.raise(d); this.noteWm(d); }
  }

  /** The app made a window another's dialog (or no longer one) after it
   * was shown. */
  protected setParent(w: Win, parent: number | undefined) {
    const p = parent === undefined ? undefined : this.wins.get(parent);
    for (let x = p; x; x = x.parent === undefined ? undefined : this.wins.get(x.parent)) if (x === w) return;
    w.parent = p?.id;
    if (p) {
      w.desk = p.desk;
      if (w.z < p.z) this.raise(w);
    }
    this.noteWm(w);
    this.changed();
  }

  /** Focus a window nobody here picked (an app opened it, or the front one
   * closed): what's being typed in the shell isn't interrupted. */
  protected focusUnasked(id: number | null, notify = true) { this.focus(id, notify, shellHasKeyboard()); }

  /** `keepKeyboard`: it's the one in front, but the page's element that has
   * the keyboard keeps it for now. */
  focus(id: number | null, notify = true, keepKeyboard = false) {
    const w = id === null ? undefined : this.wins.get(id);
    if (w && w.kind !== 'toplevel' && w.kind !== 'web') return;
    if (w?.inOwnTab) { goToOwnTab(this.id, w.id); return; }
    this.keyLayer = null; // the host gives the keyboard back too (layer_click)
    if (keepKeyboard) { /* the app gets it when that closes */ }
    else if (w && this.takesKeys(w)) keysink().focus({ preventScroll: true });
    else if (!w && document.activeElement && document.activeElement !== document.body) (document.activeElement as HTMLElement).blur();
    const newId = w ? w.id : null;
    if (this.focusedId !== newId) {
      this.releaseKeys();
      if (this.lockWin?.id !== newId) this.freeMouse();
      this.focusedId = newId;
      // Web windows aren't the host's business: no app has focus then.
      if (notify) this.send({ t: 'focus', id: w && w.kind !== 'web' ? newId : null });
    }
    if (w) {
      this.raise(w);
      if (w.minimized) w.minimized = false;
      if (w.fsBehind) {
        w.fsBehind = false;
        if (w.fullscreen) this.enterBrowserFs();
      }
      // A window on another desktop takes the screen there.
      if (!this.onDesk(w)) this.showDesk(w.desk);
      this.noteWm(w);
    }
    this.changed();
  }

  // ------------------------------------------------------------ virtual desktops

  /** On the desktop shown (or on every one). A phone has just one. */
  onDesk(w: Win) {
    return this.mobile || w.desk === -1 || w.desk === this.desks.current;
  }

  /** Top-level windows on the desktop shown, front first (the task bar's,
   * the switcher's and the overview's). */
  get deskWindows(): Win[] {
    return this.appWindows.filter((w) => this.onDesk(w));
  }

  /** Show desktop `i` (without focusing anything). */
  private showDesk(i: number) {
    this.desks.current = Math.max(0, Math.min(i, this.desks.count - 1));
    this.sendDesks();
    this.sendVisibility();
  }

  /** Switch to desktop `i`: its front window gets the keyboard. */
  switchDesk(i: number) {
    if (this.mobile) return;
    i = Math.max(0, Math.min(i, this.desks.count - 1));
    if (i === this.desks.current) return;
    this.showDesk(i);
    const front = this.deskWindows.find((w) => !w.minimized && !w.inOwnTab);
    this.focus(front ? front.id : null);
  }

  /** A desktop more, after the others; its number. */
  addDesk(): number {
    this.desks.count++;
    this.sendDesks();
    this.changed();
    return this.desks.count - 1;
  }

  /** Remove desktop `i`: its windows go to the one before it (or the
   * next, for the first). */
  removeDesk(i: number) {
    if (this.desks.count <= 1 || i < 0 || i >= this.desks.count) return;
    const to = i > 0 ? i - 1 : 0;
    for (const w of this.wins.values()) {
      if (w.desk === i) w.desk = to;
      else if (w.desk > i) w.desk--;
      else continue;
      this.noteWm(w);
    }
    this.desks.count--;
    const cur = this.desks.current;
    this.showDesk(cur > i || cur === this.desks.count ? cur - 1 : cur);
    this.changed();
  }

  /** Put a window on desktop `i` (-1: every desktop; the count: a new one).
   * It stays in front if it was: the desktop shown follows it. */
  moveToDesk(w: Win, i: number, follow = false) {
    if (i === this.desks.count) this.addDesk();
    if (i < -1 || i >= this.desks.count) return;
    for (const x of [w, ...[...this.wins.values()].filter((d) => d.parent === w.id)]) {
      x.desk = i;
      this.noteWm(x);
    }
    if (follow && i >= 0) this.switchDesk(i);
    else if (!this.onDesk(w) && this.focusedId === w.id) {
      const front = this.deskWindows.find((x) => !x.minimized && !x.inOwnTab);
      this.focus(front ? front.id : null);
    }
    this.sendVisibility();
    this.changed();
  }

  /** The session keeps the desktops for the next page. */
  private sendDesks() {
    this.send({ t: 'desks', s: { count: this.desks.count, current: this.desks.current } });
    this.changed();
  }

  /** The desktops as the last page left them (before its windows come). */
  protected setDesks(s: unknown) {
    const d = s && typeof s === 'object' ? (s as { count?: unknown; current?: unknown }) : {};
    const count = typeof d.count === 'number' && d.count >= 1 ? Math.min(Math.floor(d.count), MAX_DESKS) : 1;
    const current = typeof d.current === 'number' ? Math.max(0, Math.min(Math.floor(d.current), count - 1)) : 0;
    this.desks = { count, current };
    this.changed();
  }

  /** Bring forward a window of the app going by one of these names (see
   * `SessionInfo.apps`). Right after attaching, the windows are still
   * arriving: keep looking for a few seconds. */
  focusApp(names: string[], tries = FOCUS_TRIES) {
    const w = [...this.wins.values()].find((x) => x.kind === 'toplevel' && !!x.appId && names.includes(x.appId.toLowerCase()));
    if (w && this.status === 'open') {
      // After the host's own idea of focus has arrived.
      setTimeout(() => { this.focus(w.id); if (this.mobile) this.setOverlay(null); }, FOCUS_SETTLE);
      return;
    }
    if (tries > 0) setTimeout(() => this.focusApp(names, tries - 1), FOCUS_RETRY);
  }

  /** Mobile: bring a window to the front and hide the overlay. */
  show(w: Win) {
    this.focus(w.id);
    this.setOverlay(null);
  }

  minimize(w: Win, on: boolean) {
    // (A window in its own tab stays there, and so do its dialogs.)
    if (w.inOwnTab || this.ownWindow !== null) return;
    w.minimized = on;
    if (on && this.focusedId === w.id) this.focus(null);
    this.layout(w);
  }

  maximize(w: Win, on: boolean) {
    if (w.inOwnTab) return;
    if (w.fullscreen) {
      // Applies when fullscreen ends.
      if (w.fsRestore) w.fsRestore.maximized = on;
      return;
    }
    // Mobile apps stay maximized.
    if (!on && this.mobile) { this.layout(w); return; }
    const t = this.hasTitlebar(w) ? TITLEBAR_H : 0;
    if (on) {
      // A snapped window keeps the size it had before it was snapped.
      if (!w.maximized && !w.tiled) w.restore = { x: w.x, y: w.y, w: w.geo?.w || FALLBACK_SIZE.w, h: w.geo?.h || FALLBACK_SIZE.h };
      w.tiled = null;
      w.maximized = true;
      // What layer surfaces' exclusive zones (an app's bar) leave free,
      // unless the shell says otherwise.
      const a = windowPolicy().maximizedArea?.(w, this.desktopInfo) ?? this.workArea;
      w.x = a.x; w.y = a.y;
      w.sizeOverride = { w: a.w, h: a.h - t };
      w.fitAsked = undefined;
      if (w.kind === 'web') w.geo = { x: 0, y: 0, ...w.sizeOverride };
      else this.send({ t: 'configure', id: w.id, ...w.sizeOverride, maximized: true });
    } else if (w.maximized && w.restore) {
      w.maximized = false;
      w.x = w.restore.x; w.y = w.restore.y;
      w.sizeOverride = null;
      if (w.kind === 'web') w.geo = { x: 0, y: 0, w: w.restore.w, h: w.restore.h };
      else this.send({ t: 'configure', id: w.id, w: w.restore.w, h: w.restore.h, maximized: false });
    }
    this.layout(w);
  }

  /** The part of the screen a tile takes (title bar included): half or a
   * quarter of what a maximized window fills. */
  tileRect(w: Win, tile: Tile): Rect {
    const a = windowPolicy().maximizedArea?.(w, this.desktopInfo) ?? this.workArea;
    const hw = Math.floor(a.w / 2), hh = Math.floor(a.h / 2);
    const right = tile === 'right' || tile.endsWith('-right'), bottom = tile.startsWith('bottom');
    return {
      x: right ? a.x + hw : a.x,
      y: bottom ? a.y + hh : a.y,
      w: right ? a.w - hw : hw,
      h: tile === 'left' || tile === 'right' ? a.h : bottom ? a.h - hh : hh,
    };
  }

  /** Snaps a window to half or a quarter of the screen, or (null) gives it
   * back the place and size it had before. */
  tile(w: Win, tile: Tile | null) {
    if ((w.kind !== 'toplevel' && w.kind !== 'web') || w.inOwnTab) return;
    if (w.fullscreen) {
      if (w.fsRestore) { w.fsRestore.tiled = tile; w.fsRestore.maximized = false; }
      return;
    }
    if (this.mobile) return;
    if (!tile) {
      if (!w.tiled) return;
      w.tiled = null;
      w.sizeOverride = null;
      const r = w.restore;
      if (r) w.x = r.x, w.y = r.y;
      const size = { w: r?.w || FALLBACK_SIZE.w, h: r?.h || FALLBACK_SIZE.h };
      if (w.kind === 'web') w.geo = { x: 0, y: 0, ...size };
      else this.send({ t: 'configure', id: w.id, ...size, maximized: false });
      this.layout(w);
      return;
    }
    if (!w.maximized && !w.tiled) w.restore = { x: w.x, y: w.y, w: w.geo?.w || FALLBACK_SIZE.w, h: w.geo?.h || FALLBACK_SIZE.h };
    w.maximized = false;
    w.tiled = tile;
    const r = this.tileRect(w, tile), t = this.hasTitlebar(w) ? TITLEBAR_H : 0;
    w.x = r.x; w.y = r.y;
    w.sizeOverride = { w: r.w, h: r.h - t };
    w.fitAsked = undefined;
    if (w.kind === 'web') w.geo = { x: 0, y: 0, ...w.sizeOverride };
    else this.send({ t: 'configure', id: w.id, ...w.sizeOverride, maximized: false, tiled: TILE_EDGES[tile] });
    this.layout(w);
  }

  /** A window bigger than the desktop (it was sized on a bigger screen:
   * another tab's, or before this one shrank) is made to fit and moved into
   * view; one that fits is kept within reach. Asked once per change: an app
   * that can't be that small keeps its size. */
  private fitDesktop(w: Win) {
    if (w.kind !== 'toplevel' || this.mobile || w.maximized || w.fullscreen) return;
    if (!w.geo) { w.fitPending = true; return; }
    const a = this.workArea, t = this.hasTitlebar(w) ? TITLEBAR_H : 0, g = w.geo, lim = w.limits;
    const size = {
      w: Math.max(Math.min(g.w, a.w), lim?.minW || 0),
      h: Math.max(Math.min(g.h, a.h - t), lim?.minH || 0),
    };
    if (size.w < g.w || size.h < g.h) {
      this.send({ t: 'configure', id: w.id, ...size, maximized: false });
      w.x = Math.max(a.x, Math.min(w.x, a.x + a.w - size.w));
      w.y = Math.max(a.y, Math.min(w.y, a.y + a.h - t - size.h));
    } else {
      // A window that fits may stay partly off screen, if it can be reached.
      w.x = Math.max(0, Math.min(w.x, this.width - KEEP_ON_SCREEN.x));
      w.y = Math.max(0, Math.min(w.y, this.height - KEEP_ON_SCREEN.y));
    }
    this.layout(w);
  }

  /** The web title bar is shown (not for CSD or fullscreen windows). */
  hasTitlebar(w: Win) {
    return w.ssd && !w.fullscreen && !this.mobile;
  }

  // ------------------------------------------------------------ mobile

  /** Mobile: windows bigger than the screen (their minimum size is) are
   * shown smaller, to fit. Input coordinates are scaled back (see local
   * in attachInput). */
  fitScale(w: Win): number {
    if (!this.mobile || (w.kind !== 'toplevel' && w.kind !== 'web')) return 1;
    const size = this.contentSize(w);
    return Math.min(1, this.width / Math.max(1, size.w), this.height / Math.max(1, size.h));
  }

  setOverlay(o: 'home' | 'switcher' | null) {
    if (this.overlay === o) return;
    this.overlay = o;
    if (o) this.showKeyboard(false);
    this.changed();
  }


  /** Top-level app windows, front first (the switcher's cards). */
  get appWindows(): Win[] {
    return [...this.wins.values()]
      .filter((w) => (w.kind === 'toplevel' && !(w.parent && this.wins.has(w.parent))) || w.kind === 'web')
      .sort((a, b) => b.z - a.z);
  }

  /** Mobile: a maximized app that can't be as narrow (or as short) as the
   * screen is shown scaled down; make it as tall (or wide) as fills the
   * screen at that scale. Asked once per size, in case the app refuses. */
  private fillScreen(w: Win) {
    const g = w.geo, W = this.width, H = this.height, lim = w.limits;
    if (!g || (g.w <= W + 1 && g.h <= H + 1)) return;
    // Only for apps whose minimum size really is bigger than the screen
    // (not one still at its size from before it was maximized).
    if (!lim || (lim.minW <= W + 1 && lim.minH <= H + 1)) return;
    const k = Math.min(W / g.w, H / g.h);
    const want = { w: Math.round(Math.max(g.w, W / k)), h: Math.round(Math.max(g.h, H / k)) };
    if (Math.abs(want.w - g.w) <= 2 && Math.abs(want.h - g.h) <= 2) return;
    const key = `${want.w}x${want.h}`;
    if (w.fitAsked === key) return;
    w.fitAsked = key;
    w.sizeOverride = want;
    this.send({ t: 'configure', id: w.id, ...want, maximized: true });
  }

  /** Mobile: a window's place. Main windows fill the screen; dialogs are
   * centred, no bigger than it. */
  private placeMobile(w: Win) {
    if (w.kind === 'popup' || w.kind === 'override' || w.fullscreen) return;
    const isDialog = w.kind === 'toplevel' && w.parent && this.wins.has(w.parent);
    if (!isDialog) { this.maximize(w, true); return; }
    const g = w.geo;
    if (!g) return;
    const W = this.width, H = this.height;
    if (g.w > W || g.h > H) {
      const size = { w: Math.min(g.w, W), h: Math.min(g.h, H) };
      this.send({ t: 'configure', id: w.id, ...size, maximized: false });
    }
    w.x = Math.max(0, Math.round((W - Math.min(g.w, W)) / 2));
    w.y = Math.max(0, Math.round((H - Math.min(g.h, H)) / 2));
    this.layout(w);
  }

  /** The focused window is fullscreen: the shell gets out of the way. */
  get fullscreenShown(): boolean {
    const w = this.focusedId === null ? undefined : this.wins.get(this.focusedId);
    return !!w && w.fullscreen && !w.minimized;
  }

  // ------------------------------------------------------------ own tabs

  /** Whether this page is the window's own tab. */
  protected isOwn(w: Win) {
    return this.ownWindow === w.id;
  }

  /** Whether a window can be opened in a tab of its own: an app's, not a
   * dialog (which goes with its window). */
  canHaveTab(w: Win) {
    return w.kind === 'toplevel' && !w.inOwnTab && this.ownWindow === null && !this.mobile && !(w.parent && this.wins.has(w.parent));
  }

  /** Open a window in a browser tab of its own. (The session says so once
   * it's there.) */
  openOwnTab(w: Win) {
    goToOwnTab(this.id, w.id);
  }

  /** Bring a window back from its own tab, which closes. */
  endOwnTab(w: Win) {
    this.send({ t: 'own_tab_end', id: w.id });
  }

  /** In its own tab, the window is all there is. Only one that asked for it
   * hears it's full screen: others would hide their menus and tabs. */
  private fillTab(w: Win, again = false) {
    const size = { w: this.width, h: this.height };
    w.x = 0; w.y = 0;
    w.fullscreen = true;
    if (!again && w.sizeOverride?.w === size.w && w.sizeOverride.h === size.h) return;
    w.sizeOverride = size;
    this.layout(w);
    this.send({ t: 'configure', id: w.id, ...size, maximized: !w.askedFull, fullscreen: !!w.askedFull });
  }

  /** A window goes to a tab of its own: the desktop keeps how to show it
   * again, and lists it. */
  private leaveForTab(w: Win, back: NonNullable<Win['comesBack']>) {
    w.comesBack = back;
    w.inOwnTab = true;
    w.fullscreen = false;
    w.fsRestore = undefined;
    w.maximized = back.maximized;
    w.tiled = back.tiled;
    if (this.focusedId === w.id) {
      const next = this.deskWindows.find((x) => !x.minimized && !x.inOwnTab);
      this.focus(next ? next.id : null);
    }
    this.leaveBrowserFs();
    this.layout(w);
  }

  protected wentToTab(w: Win) {
    if (w.inOwnTab) return;
    const r = w.fullscreen ? w.fsRestore : undefined;
    if (r) { w.x = r.x; w.y = r.y; }
    const size = r ? { w: r.w, h: r.h } : w.geo && { w: w.geo.w, h: w.geo.h };
    this.leaveForTab(w, { size, maximized: r ? r.maximized : w.maximized, tiled: (r ? r.tiled : w.tiled) || null });
  }

  /** It's back, as it was before. `size`: what it had then; `fullscreen`: the
   * app wants to be full screen now. */
  protected cameBackFromTab(w: Win, size: Size | null, fullscreen: boolean) {
    const back = w.comesBack;
    w.inOwnTab = false;
    w.comesBack = undefined;
    w.sentX = w.sentY = null;
    w.hiddenSent = undefined;
    w.minimized = false;
    w.sizeOverride = null;
    w.maximized = false;
    w.tiled = null;
    const own = back?.size ?? size ?? FALLBACK_SIZE;
    // (Kept: what it gets once it's neither maximized nor snapped.)
    const keep = w.restore;
    if (back?.maximized) this.maximize(w, true);
    else if (back?.tiled) this.tile(w, back.tiled);
    else this.send({ t: 'configure', id: w.id, w: own.w, h: own.h, maximized: false });
    if (keep && (back?.maximized || back?.tiled)) w.restore = keep;
    if (fullscreen) this.setFullscreen(w, true);
    this.layout(w);
    this.focus(w.id);
  }

  /** The browser went full screen for a window, and none needs it now. */
  private leaveBrowserFs() {
    clearTimeout(this.leaveTimer);
    this.leaveTimer = window.setTimeout(() => {
      if (!this.enteredBrowserFs || !document.fullscreenElement || [...this.wins.values()].some((x) => x.fullscreen)) return;
      this.enteredBrowserFs = false;
      this.leaving = document.exitFullscreen().catch(() => {});
    }, FS_LEAVE_DELAY);
  }
  private leaveTimer = 0;
  /** Done once the browser has left full screen: until then it says it's
   * still in it. */
  private leaving: Promise<void> = Promise.resolve();

  /** An app asks for a window of its to be full screen, or not any more. In
   * the background it becomes so where it is: Alt+Tab out of a game makes
   * Wine put the game's old size back, and if that's the whole screen, ask
   * for full screen again. Coming to the front would undo the Alt+Tab.
   * (Behind another window of its app it does come: that's a slideshow
   * started from its document.) */
  protected fullscreenRequested(w: Win, on: boolean) {
    const front = this.focusedId === null ? undefined : this.wins.get(this.focusedId);
    const behind = !!front && front !== w && (!w.appId || front.appId !== w.appId);
    this.setFullscreen(w, on, behind);
  }

  /** Let the browser go full screen too, if it allows it now (right after a
   * key press or click, e.g. F11 in the app). */
  private enterBrowserFs() {
    const enter = () => { if (!document.fullscreenElement) enterFullscreen().then((on) => { if (on) this.enteredBrowserFs = true; }); };
    // (At once if it can: it's only allowed for so long after the key press.)
    if (document.fullscreenElement) this.leaving.then(enter);
    else enter();
  }

  /** `behind`: don't bring it to the front. */
  setFullscreen(w: Win, on: boolean, behind = false) {
    if (w.inOwnTab) return;
    if (this.isOwn(w)) {
      w.askedFull = on;
      this.fillTab(w, true);
      return;
    }
    if (on) {
      const already = w.fullscreen;
      const size = this.fullscreenSize;
      if (already && w.sizeOverride?.w === size.w && w.sizeOverride.h === size.h) return;
      if (!already) {
        // A snapped window's place is its tile's; its own size is kept in
        // `restore`, so it goes back to the tile.
        w.fsRestore = { x: w.x, y: w.y, w: w.geo?.w || FALLBACK_SIZE.w, h: w.geo?.h || FALLBACK_SIZE.h, maximized: w.maximized, tiled: w.tiled };
        w.fsBehind = behind;
        if (!behind) this.enterBrowserFs();
      }
      w.fullscreen = true;
      w.x = 0; w.y = 0;
      w.sizeOverride = size;
      if (w.kind === 'web') w.geo = { x: 0, y: 0, ...w.sizeOverride };
      else this.send({ t: 'configure', id: w.id, ...w.sizeOverride, maximized: w.maximized, fullscreen: true });
      // Only when it becomes full screen: its size is set anew each time
      // the desktop's changes, as it does when a window opens over it (the
      // bars come back), and that one has to stay in front.
      if (!already && !behind && this.focusedId !== w.id) this.focus(w.id);
    } else if (w.fullscreen) {
      w.fullscreen = false;
      const r = w.fsRestore;
      w.fsRestore = undefined;
      w.sizeOverride = null;
      this.leaveBrowserFs();
      if (r?.maximized) {
        w.maximized = false;
        this.maximize(w, true);
        return;
      }
      if (r?.tiled) {
        w.tiled = null;
        const keep = w.restore;
        this.tile(w, r.tiled);
        w.restore = keep;
        return;
      }
      if (r) { w.x = r.x; w.y = r.y; }
      const size = { w: r?.w || FALLBACK_SIZE.w, h: r?.h || FALLBACK_SIZE.h };
      if (w.kind === 'web') w.geo = { x: 0, y: 0, ...size };
      else this.send({ t: 'configure', id: w.id, ...size, maximized: false, fullscreen: false });
    }
    this.layout(w);
  }

  private enteredBrowserFs = false;

  /** File dialogs apps asked for (the FileChooser portal). */
  fileDialogs: FileDialogReq[] = [];

  /** The file dialog a window is waiting for: it's shown on that window.
   * (Those of no window that's here cover the desktop.) */
  fileDialogOf(w: Win): FileDialogReq | undefined {
    return this.fileDialogs.find((d) => d.window === w.id);
  }

  /** Whether typing is for the window's app: not in the shell's own windows,
   * or while a file dialog is on it. */
  takesKeys(w: Win | undefined): boolean {
    return !!w && w.kind !== 'web' && !this.fileDialogOf(w);
  }

  isBlocked(w: Win) {
    if (this.fileDialogOf(w)) return true;
    for (const x of this.wins.values()) if (x.modal && x.parent === w.id) return true;
    return false;
  }

  /** A click on a window blocked by a modal dialog brings the dialog forward. */
  modalFor(w: Win): Win | undefined {
    return [...this.wins.values()].find((x) => x.modal && x.parent === w.id);
  }

  ringBell(w?: Win) {
    if (w) { w.bell++; this.changed(); }
    else toasts.show('An app rang the bell.', 2000);
  }

  /** Windows change all the time: work out which can be seen once things
   * settle (this frame). */
  override changed() {
    super.changed();
    if (!this.visibilityQueued) {
      this.visibilityQueued = true;
      queueMicrotask(() => { this.visibilityQueued = false; this.sendVisibility(); });
    }
  }
  private visibilityQueued = false;

  /** Tell the host which windows nobody can see (minimized, or under a
   * maximized or fullscreen window): it stops streaming them and lets
   * their apps rest. */
  private sendVisibility() {
    if (!this.connected) return;
    const all = [...this.wins.values()].filter((w) => (w.kind === 'toplevel' || w.kind === 'web') && !w.inOwnTab);
    const covers = all.filter((o) => !o.minimized && this.onDesk(o) && (o.maximized || o.fullscreen));
    for (const w of all) {
      if (w.kind !== 'toplevel') continue;
      const hidden = w.minimized || !this.onDesk(w) || covers.some((o) => o !== w && o.z > w.z);
      if (w.hiddenSent === hidden || (w.hiddenSent === undefined && !hidden)) {
        w.hiddenSent = hidden;
        continue;
      }
      w.hiddenSent = hidden;
      this.send({ t: 'hidden', id: w.id, on: hidden });
    }
  }

  // ------------------------------------------------------------ window extras

  /** u8 kind=5 | u32 id | u8 mime length | mime | image (no mime: none) */
  protected onIcon(buf: ArrayBuffer) {
    const dv = new DataView(buf);
    const id = dv.getUint32(1, true);
    const n = dv.getUint8(5);
    const mime = new TextDecoder().decode(new Uint8Array(buf, 6, n));
    const w = this.wins.get(id);
    if (!w) return;
    if (w.icon) URL.revokeObjectURL(w.icon);
    if (!n) { w.icon = undefined; this.changed(); return; }
    w.icon = URL.createObjectURL(new Blob([new Uint8Array(buf, 6 + n)], { type: mime }));
    this.changed();
  }

  /** Stop watching the desktop's size (the session is going away). */
  protected stopDesktop() {
    this.resizeObs?.disconnect();
  }
}
