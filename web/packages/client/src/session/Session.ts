// One session attached to this tab: its connection, its windows, and the
// input, clipboard, audio and drag-and-drop bridges.
//
// The browser is the window manager: it owns window positions, stacking,
// focus, decorations and sizes. The session's compositor streams window
// contents and forwards protocol requests (move/resize/maximize) here.
//
// The window model lives here and React renders it (components watch the
// session's Emitter). What must stay fast is imperative: each window's
// canvas is drawn by the network worker, and pointer input goes straight
// from the window's hit area to the socket.
//
// The class is built in layers, one file each, every one extending the
// one before:
//   connection.ts  the WebSocket (in the network worker), reconnecting
//   windows.ts     window state, focus, maximize/fullscreen, mobile layout
//   move.ts        moving and resizing
//   pointer.ts     mouse/touch input, pointer lock, drag and drop, drops
//   keyboard.ts    keys, input methods, on-screen keyboard, clipboard
//   Session.ts     (this) messages from the host, sound, tray, apps,
//                  notifications, media, file dialogs
// A layer that needs something from a later one declares it abstract.
// Types are in types.ts; page helpers (the keysink…) in page.ts.

import { api } from '../api';
import { named, type SharedParts } from '../sharing';
import { hintBrowserFullscreen } from '../fullscreen';
import { toasts } from '../store';
import { syncMediaSession } from './media';
import { audioPref, audioRunning } from './audio';
import { canSendCamera, openCamera } from './camera';
import { Screens, sharesThisTab } from './screens';
import { look } from '../look';
import { checkProtocol } from '../protocol';
import { padError, rumble } from './gamepads';
import { EVDEV } from './evdev';
import { Keyboard } from './keyboard';
import { becomeOwnTabOf } from './ownTab';
import { keysink } from './page';
import { TITLEBAR_H, type AccessRequest, type AssistantGo, type AssistantState, type AppNotification, type AppShortcuts, type AppShortcutsRequest, type MediaPlayer, type MixerState, type MixerTarget, type ScreenRequest,
  type RunningApp, type SharedUse, type SoundPlace, type TrayItem, type TrayMenuItem } from './types';

export * from './types';
export { animationsOn, isTyping } from './page';
export { retryClipboardWrite } from './keyboard';

/** The host answers requests (rpc) and tray menus at once; these only
 * stop a stuck one from waiting forever. */
const RPC_TIMEOUT = 15000;
const TRAY_MENU_TIMEOUT = 4000;
/** While someone looks at running apps, they're asked for this often. */
const APPS_POLL = 2000;
/** How long a notification shows when its app leaves it to us. */
const NOTIFICATION_TIME = 6000;
/** A choice of a shared device shows at once; if the device hasn't
 * connected this long after, what's really used shows again. */
const SHARED_WAIT = 5000;
/** An app has used the camera this long, and none is chosen: said so. (Some
 * only look whether there is one.) */
const CAMERA_OFF_AFTER = 1000;
/** Cursor size when the theme doesn't say. */
const DEFAULT_CURSOR_SIZE = 24;

/** The session receiving keyboard input and global events. */
let active: Session | null = null;

/** Give the keyboard back to the focused app window of the session in
 * front, as after a shell's menu, popover or dialog closes. Only if the
 * keyboard isn't somewhere else that wants it: nowhere (the page), or
 * inside `from` (the element closing). */
export function returnFocusToApp(from?: Element | null) {
  const el = document.activeElement;
  const idle = !el || el === document.body || !el.isConnected || (!!from && from.contains(el));
  const s = active;
  if (!idle || !s || s.focusedId === null || !s.takesKeys(s.wins.get(s.focusedId))) return;
  keysink().focus({ preventScroll: true });
}
export const activeSession = () => active;

/** The shell shows something else over everything (see
 * `manager.setCovered`). */
let covered = false;
export function coverAll(on: boolean) { covered = on; }

export class Session extends Keyboard {
  /** The session hosts a system tray (it has a private D-Bus bus). */
  trayAvailable = false;
  /** Why apps can't ask for global shortcuts here, if they can't (see
   * wire-protocol.md: `hello`); null when they can. */
  appShortcutsProblem: 'dbus_off' | 'no_bus' | 'no_backend' | 'no_portal' | null = null;
  tray: TrayItem[] = [];
  /** Apps' shortcuts kept on the host (the GlobalShortcuts portal). */
  appShortcuts: AppShortcuts[] = [];
  /** Apps asking for shortcuts, waiting for the user. */
  shortcutRequests: AppShortcutsRequest[] = [];
  private rpcs = new Map<number, (m: any) => void>();
  private nextRpc = 1;
  /** Media players, the one to show first (playing, or played last). */
  media: MediaPlayer[] = [];
  /** When `media` arrived (positions are as of then). */
  mediaAt = 0;
  /** Volumes of the session's sound output, microphone and app streams. */
  mixer: MixerState | null = null;
  /** Apps see a camera here (the session has PipeWire). */
  cameraAvailable = false;
  /** An app uses the camera now. */
  cameraUsed = false;
  /** This device's camera is the session's: its pictures are sent while an
   * app uses it. */
  private cameraHere = false;
  private cameraTimer = 0;
  /** Questions whether an app may do something, waiting for the user. */
  accessRequests: AccessRequest[] = [];
  /** An AI assistant at work here, or asking to be. */
  assistant: AssistantState | null = null;
  /** GTK apps' colours are looked after by something else (Stylix, say), so
   * `look.apps` doesn't reach them. */
  gtkManaged = false;
  /** Apps the user let use the camera, or didn't (once asked for, see
   * askCameraApps). */
  cameraApps: { app: string; allowed: boolean }[] | null = null;
  /** Apps that want to share the screen, waiting for the user. */
  screenRequests: ScreenRequest[] = [];
  /** The browser asks what to share now. */
  private choosingScreen = false;
  /** Screens of this device that apps share now. */
  private readonly screens = new Screens((msg) => this.sendPicture(msg), () => this.picturesBusy, (id) => { this.send({ t: 'screen_stop', id }); this.changed(); });
  /** Another device's microphone, speakers and camera, used by this session. */
  shared: SharedUse | null = null;
  /** What was chosen of one, until the session says it's so. */
  private asked: ({ id: string } & SharedParts) | null = null;
  private askedTimer = 0;
  /** Running apps, while someone is looking (see watchApps). */
  apps: RunningApp[] | null = null;
  private appsWatchers = 0;
  private appsTimer = 0;
  /** App notifications popped up now. */
  notifications: AppNotification[] = [];
  /** Every notification still open (newest first): those popped up, and
   * those that went away on their own (the notification list). */
  notificationList: AppNotification[] = [];
  private notifyTimers = new Map<number, number>();
  private trayMenuWaiters = new Map<string, (items: TrayMenuItem[]) => void>();
  private wakeSentinel: WakeLockSentinel | null = null;
  /** The browser was asked for it, and hasn't answered yet. */
  private wakeAsked = false;
  private wakeWanted = false;

  /** A window's own tab: whether some page has the session's desktop. That
   * one plays the sound. */
  private desktopOpen = false;
  /** A window's own tab: the window is back on the desktop, or closed. */
  tabOver = false;

  constructor(id: string, name: string, ownWindow: number | null = null) {
    super(id, name, ownWindow);
    this.dnd.icon.className = 'dnd-icon hidden';
    document.body.append(this.dnd.icon);
    // Opus didn't work in this browser after all: PCM instead.
    this.player.onOpusFailed = () => { if (this.isActive && audioPref.on) this.send({ t: 'audio', on: true, opus: false }); };
    this.connect();
  }

  /** Disconnect for good (detach from this tab). The session keeps running. */
  destroy() {
    this.destroyed = true;
    clearTimeout(this.retryTimer);
    this.setActive(false);
    this.worker.postMessage({ t: 'close' });
    this.worker.terminate();
    this.mic.stop();
    this.camera.stop();
    this.screens.stopAll();
    clearTimeout(this.cameraTimer);
    this.player.close();
    this.dnd.icon.remove();
    this.stopDesktop();
    for (const w of [...this.wins.values()]) if (w.icon) URL.revokeObjectURL(w.icon);
  }

  /** In front in this tab (gets the keyboard and plays sound). */
  setActive(on: boolean) {
    if (on === this.isActive) return;
    this.isActive = on;
    if (on) {
      active?.setActive(false);
      active = this;
      this.startAudio();
      this.sendActive();
      if (this.focusedId !== null && this.takesKeys(this.wins.get(this.focusedId))) keysink().focus({ preventScroll: true });
    } else {
      if (active === this) active = null;
      this.releaseKeys();
      this.send({ t: 'audio', on: false });
      this.freeMouse();
      this.send({ t: 'release_buttons' });
    }
    this.updateVisible();
    this.changed();
  }

  get activeInTab() { return this.isActive; }

  /** Streamed only while shown (in front, tab visible). */
  updateVisible() {
    const on = this.isActive && document.visibilityState === 'visible' && !covered;
    if (on === this.visible) return;
    this.visible = on;
    this.send({ t: 'visible', on });
    if (on) this.sendOutput();
  }

  // ------------------------------------------------------------ messages

  protected onMessage(m: any) {
    const w = this.wins.get(m.id);
    switch (m.t) {
      case 'hello':
        checkProtocol(`Session “${this.name}”`, m.protocol, 'end it and start a new one');
        this.socketName = m.socket;
        this.audioAvailable = !!m.audio;
        this.microphoneOpus = !!m.microphone_opus;
        this.trayAvailable = !!m.tray;
        this.appShortcutsProblem = m.app_shortcuts_problem ?? null;
        this.mobile = !!m.mobile;
        this.desktopOpen = !!m.desktop;
        if (this.appsWatchers) this.send({ t: 'list_apps' });
        this.sendAppearance();
        this.mic.stop();
        this.camera.stop();
        this.cameraHere = false;
        this.accessRequests = [];
        this.assistant = null;
        this.screenRequests = [];
        // (Those shared go on: `screens` says which the session still has.)
        this.screens.reconnected();
        this.shared = null;
        if (this.isActive) this.startAudio();
        break;
      case 'replaced': this.status = 'replaced'; this.screens.stopAll(); break;
      case 'clipboard': this.onClipboard(m); break;
      case 'clipboard_cleared': this.lastClip = null; break;
      case 'new_toplevel':
        this.newToplevel(m);
        if (m.drag) this.dragWindow(this.wins.get(m.id)!, m.drag);
        break;
      case 'drag_window': if (w && m.drag) this.dragWindow(w, m.drag); break;
      case 'decorations': if (w) { w.ssd = m.ssd; this.layout(w); } break;
      case 'own_tab':
        if (this.ownWindow !== null) {
          if (m.on) { this.ownWindow = m.id; becomeOwnTabOf(this.id, m.id); }
          else { this.tabOver = true; this.status = 'ended'; }
          this.changed();
        } else if (w && m.on) this.wentToTab(w);
        else if (w?.inOwnTab) this.cameBackFromTab(w, m.w ? { w: m.w, h: m.h } : null, !!m.fullscreen);
        break;
      case 'desktop':
        this.desktopOpen = m.on;
        if (m.on) this.send({ t: 'audio', on: false });
        else this.startAudio();
        break;
      case 'activate': if (w && !w.inOwnTab) this.focusUnasked(w.id); break;
      case 'new_popup': this.newPopup(m); break;
      case 'new_override': this.newOverride(m); break;
      case 'override_moved': if (w) this.onOverrideMoved(w, m); break;
      case 'new_layer': this.newLayer(m); break;
      case 'layer_moved': if (w) { Object.assign(w, { ox: m.x, oy: m.y, layer: m.layer, keyboard: m.keyboard }); this.layout(w); } break;
      case 'work_area': {
        const full = m.w <= 0 || m.h <= 0;
        this.work = full ? null : { x: m.x, y: m.y, w: m.w, h: m.h };
        for (const x of this.wins.values()) {
          if (x.maximized && !x.fullscreen) this.maximize(x, true);
          else if (x.tiled && !x.fullscreen) this.tile(x, x.tiled);
        }
        break;
      }
      case 'set_position':
        // An X11 app moved itself. (m.x/m.y = content origin.)
        if (w && w.kind === 'toplevel' && !w.maximized) {
          w.x = m.x;
          w.y = m.y - (w.ssd ? TITLEBAR_H : 0);
          w.sentX = m.x; w.sentY = m.y; // the host already knows
          this.layout(w);
        } else if (w && w.kind === 'toplevel') {
          // Refused: make sure X knows where the window really is.
          w.sentX = w.sentY = null;
          this.layout(w);
        }
        break;
      case 'destroy': this.destroyWin(m.id); break;
      case 'title':
        if (w) { w.title = m.title || m.app_id || 'untitled'; w.appId = m.app_id; this.changed(); }
        break;
      case 'geometry':
        if (w) this.onGeometry(w, m);
        break;
      case 'popup_moved':
        if (w) { w.px = m.x; w.py = m.y; this.layout(w); }
        break;
      case 'cursor': this.setCursor(m.name); break;
      case 'focused': if (!w?.inOwnTab) this.focusUnasked(m.id, false); break;
      case 'move_request': if (w) this.startMove(w, true); break;
      case 'resize_request': if (w) this.startResize(w, m.edges, true); break;
      case 'maximize_request': if (w) this.maximize(w, m.on); break;
      case 'fullscreen_request': if (w) this.fullscreenRequested(w, m.on); break;
      case 'minimize_request': if (w) this.minimize(w, true); break;
      case 'parent': if (w) this.setParent(w, m.parent ?? undefined); break;
      case 'modal': if (w) { w.modal = m.on; this.changed(); } break;
      case 'bell': this.ringBell(w); break;
      case 'wake_lock': this.wakeLock(m.on); break;
      case 'tray': this.tray = m.items; this.changed(); break;
      case 'file_chooser': this.fileDialogs = [...this.fileDialogs.filter((d) => d.id !== m.id), m]; this.changed(); break;
      case 'file_chooser_close': this.fileDialogs = this.fileDialogs.filter((d) => d.id !== m.id); this.changed(); break;
      case 'app_shortcuts': this.appShortcuts = m.apps; this.changed(); break;
      case 'app_shortcuts_request': this.shortcutRequests = [...this.shortcutRequests.filter((r) => r.id !== m.id), m]; this.changed(); break;
      case 'app_shortcuts_request_close': this.shortcutRequests = this.shortcutRequests.filter((r) => r.id !== m.id); this.changed(); break;
      case 'fs_list': case 'fs_places': case 'fs_mkdir': case 'fs_find': {
        const r = this.rpcs.get(m.req);
        if (r) { this.rpcs.delete(m.req); r(m); }
        break;
      }
      case 'rumble': rumble(m.pad, m.strong, m.weak, m.ms); break;
      case 'pad_error': padError(m.error); break;
      case 'spawn_exit': window.dispatchEvent(new CustomEvent('webde-spawn-exit', { detail: { session: this.id, cmd: m.cmd, code: m.code, secs: m.secs } })); break;
      case 'mixer': this.mixer = { output: m.output, input: m.input, apps: m.apps || [], recording: m.recording || [] }; this.changed(); break;
      case 'shared': this.onShared(m); break;
      case 'app_colors': this.gtkManaged = m.gtk_managed; this.changed(); break;
      case 'camera': this.sendCamera(m.on); break;
      case 'camera_state': this.onCameraState(m); break;
      case 'camera_apps': this.cameraApps = m.apps; this.changed(); break;
      case 'access': this.accessRequests = [...this.accessRequests.filter((r) => r.id !== m.id), m]; this.changed(); break;
      case 'assistant': this.assistant = m.on || m.asks ? m : null; this.changed(); break;
      case 'screen_request': this.screenRequests = [...this.screenRequests.filter((r) => r.id !== m.id), m]; this.changed(); break;
      case 'screen_request_close': this.screenRequests = this.screenRequests.filter((r) => r.id !== m.id); this.changed(); break;
      case 'screens': for (const id of this.screens.update(m.list)) this.send({ t: 'screen_stop', id }); this.changed(); break;
      case 'screen_key': this.screens.key(m.id); break;
      case 'access_close': this.accessRequests = this.accessRequests.filter((r) => r.id !== m.id); this.changed(); break;
      case 'media': this.media = m.players; this.mediaAt = performance.now(); this.changed(); syncMediaSession(); break;
      case 'tray_menu': this.trayMenuWaiters.get(m.id)?.(m.items); this.trayMenuWaiters.delete(m.id); break;
      case 'apps_running': this.apps = m.apps; this.changed(); break;
      case 'notify': this.addNotification(m); break;
      case 'error': toasts.show(String(m.msg), 8000); break;
      case 'notify_close': this.dropNotification(m.id); break;
      case 'desks': this.setDesks(m.s); break;
      case 'notifications': this.notificationList = [...m.list].reverse(); this.changed(); break;
      case 'pointer_lock': this.onHostPointerLock(m.on ? w || null : null); break;
      case 'dnd': this.setDnd(m.on); break;
      case 'dnd_files': this.onDraggedFiles(m); break;
      case 'ime': this.setIme(m); break;
      // (Every second. After a new connection the windows come first.)
      case 'net': this.net = m; this.windowsAnnounced(); this.changed(); break;
    }
  }

  /** Ask the host something (file dialog: list a folder…). */
  rpc<T = any>(msg: Record<string, unknown>): Promise<T> {
    const req = this.nextRpc++;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => { this.rpcs.delete(req); reject(new Error('no answer')); }, RPC_TIMEOUT);
      this.rpcs.set(req, (m) => { clearTimeout(timer); resolve(m); });
      this.send({ ...msg, req });
    });
  }

  /** Answer a file dialog (no paths: cancelled). */
  fileDialogDone(id: number, paths: string[] | null, choices: Record<string, string> = {}, filter: number | null = null) {
    this.fileDialogs = this.fileDialogs.filter((d) => d.id !== id);
    this.send({ t: 'file_chooser_done', id, paths, choices, filter });
    this.changed();
  }

  /** Answer an app asking for shortcuts: the keys for each (keys "":
   * none); null: not now (it may ask again). */
  appShortcutsDone(id: number, shortcuts: { id: string; keys: string; label: string }[] | null) {
    this.shortcutRequests = this.shortcutRequests.filter((r) => r.id !== id);
    this.send({ t: 'app_shortcuts_done', id, shortcuts });
    this.changed();
  }

  /** Answer whether an app may do something; null: not now (it's asked
   * again next time). */
  accessDone(id: number, allow: boolean | null, choices: Record<string, string> = {}) {
    this.accessRequests = this.accessRequests.filter((r) => r.id !== id);
    this.send({ t: 'access_done', id, ...(allow === null ? {} : { allow, choices }) });
    this.changed();
  }

  /** Answer an assistant that asks to use this session (`assistant.asks`). */
  assistantMay(n: number, allow: boolean) {
    this.send({ t: 'assistant_may', n, allow });
  }

  /** What the assistant working here may do from now on: go on, wait, or
   * nothing at all. */
  assistantGo(go: AssistantGo) {
    this.send({ t: 'assistant_go', go });
  }

  /** An app shares this device's screen. */
  get sharesScreen() { return this.screens.ids.length > 0; }

  /** Let an app have the screen: the browser asks which one, so call it from
   * a click. */
  async shareScreen(id: number) {
    const r = this.screenRequests.find((x) => x.id === id);
    if (!r || this.choosingScreen) return;
    let answer = {};
    this.choosingScreen = true;
    const full = !!document.fullscreenElement;
    try { answer = await this.screens.choose(id, r.cursor); } catch (e: any) {
      // (That the user closed the browser's question is their answer.)
      if (e?.name !== 'NotAllowedError') toasts.show(`The screen can’t be shared: ${e?.message || e}`, 8000, 'critical');
    } finally { this.choosingScreen = false; }
    if (!this.screenRequests.includes(r)) { this.screens.stop(id); return; } // the app gave up, or the connection was lost
    this.answerScreen(id, answer);
    // The browser ended it for this.
    if (full && sharesThisTab()) hintBrowserFullscreen();
  }

  /** Don't let an app have the screen. */
  refuseScreen(id: number) { this.answerScreen(id, {}); }

  private answerScreen(id: number, answer: object) {
    this.screenRequests = this.screenRequests.filter((r) => r.id !== id);
    this.send({ t: 'screen_share', id, ...answer });
    this.changed();
  }

  /** Stop sharing this device's screen with every app. */
  stopScreens() {
    for (const id of this.screens.ids) this.send({ t: 'screen_stop', id });
    this.screens.stopAll();
    this.changed();
  }

  /** Ask for `cameraApps`; `forget` an app's answer first, so it's asked
   * again next time. */
  askCameraApps(forget?: string) {
    this.send({ t: 'camera_apps', ...(forget === undefined ? {} : { forget }) });
  }

  /** Press and let go of keys (`KeyboardEvent.code`s, in order) in window
   * `id`, which has the keyboard for that moment only. */
  sendKeys(id: number, codes: string[]) {
    const evdev = codes.map((c) => EVDEV[c]).filter((c): c is number => c !== undefined);
    if (evdev.length) this.send({ t: 'send_keys', id, codes: evdev });
  }

  /** An app's shortcut went down or up (the app hears of it). */
  appShortcutPressed(app: string, id: string, pressed: boolean) {
    this.send({ t: 'app_shortcut', app, id, pressed });
  }

  /** New keys for an app's shortcut ("": none). */
  setAppShortcut(app: string, id: string, keys: string, label: string) {
    this.send({ t: 'app_shortcut_set', app, id, keys, label });
  }

  /** Forget an app's shortcuts: it asks again the next time. */
  forgetAppShortcuts(app: string) {
    this.send({ t: 'app_shortcuts_forget', app });
  }

  /** The shell's look, for apps (Settings portal: dark mode, accent…). */
  sendAppearance() {
    const l = look.value;
    this.send({ t: 'appearance', dark: l.dark, accent: l.accent, animations: l.animations, cursor_theme: l.cursorTheme, cursor_size: l.cursorSize || DEFAULT_CURSOR_SIZE, icon_theme: l.iconTheme, font: l.font, colors: l.colors, terminals: l.terminals, apps: l.apps });
  }

  /** Control the session's (first) media player. */
  mediaAction(action: string, player = this.media[0], position?: number) {
    if (!player) return;
    this.send({ t: 'media', player: player.id, action, ...(position !== undefined ? { position } : {}) });
  }

  // ------------------------------------------------------------ audio

  /** Start playback (browsers allow it only after a user gesture). */
  async startAudio() {
    if (!this.audioAvailable || !audioPref.on || !this.isActive || (this.ownWindow !== null && this.desktopOpen)) return;
    try {
      if (await this.player.start()) this.send({ t: 'audio', on: true, opus: await this.player.opus() });
    } catch { /* needs a gesture first */ }
  }

  /** First click or key press: unlock playback. */
  onGesture() {
    if (!audioRunning()) this.startAudio();
  }

  /** The session's sound on or off, on whichever device plays it. */
  async toggleAudio() {
    if (this.place('speakers') !== 'off' && this.sharedNow()?.speakers) return this.setPlace('speakers', 'off');
    audioPref.on = !audioPref.on;
    if (audioPref.on) await this.startAudio();
    else this.send({ t: 'audio', on: false });
    this.changed();
  }

  /** Mixer: change a volume (percent) or mute. Shown at once; the
   * session's report confirms it. */
  setVolume(target: MixerTarget, change: { volume?: number; mute?: boolean }, id?: number) {
    const m = this.mixer;
    if (m) {
      const item = target === 'sink' ? m.output : target === 'source' ? m.input
        : (target === 'sink_input' ? m.apps : m.recording).find((x) => x.id === id);
      if (item) Object.assign(item, change);
      this.changed();
    }
    this.send({ t: 'volume', target, ...(id !== undefined ? { id } : {}), ...change });
  }

  private startMic() { return this.mic.start((msg) => this.sendBinary(msg), () => this.microphoneOpus); }

  /** Restart the microphone (other device or settings). */
  async restartMic() {
    if (!this.mic.on) return;
    this.mic.stop();
    try { await this.startMic(); } catch (err: any) {
      this.send({ t: 'mic_off' });
      toasts.show(`The microphone isn’t available: ${err?.message || err}`, 5000, 'critical');
    }
    this.changed();
  }

  /** Whose microphone, speakers and camera the session uses. */
  place(part: keyof SharedParts): SoundPlace {
    const d = this.sharedNow();
    if (d?.[part]) return d.id;
    return (part === 'microphone' ? this.mic.on : part === 'camera' ? this.cameraHere : audioPref.on) ? 'here' : 'off';
  }

  /** The shared device used now, or chosen just now. */
  private sharedNow() {
    return this.asked ?? (this.shared?.state === 'on' ? this.shared : null);
  }

  /** Choose whose microphone, speakers or camera to use. */
  async setPlace(part: keyof SharedParts, place: SoundPlace) {
    if (place === this.place(part)) return;
    // Lost, and maybe coming back: what it's to go on with then.
    const now = this.sharedNow() ?? this.shared;
    if (place !== 'here' && place !== 'off') {
      const kept = now?.id === place ? now : null;
      await this.useShared(place, { microphone: !!kept?.microphone, speakers: !!kept?.speakers, camera: !!kept?.camera, [part]: true });
      return;
    }
    if (now?.[part]) await this.useShared(now.id, { microphone: now.microphone, speakers: now.speakers, camera: now.camera, [part]: false });
    if (part === 'microphone') {
      if (this.mic.on !== (place === 'here')) await this.toggleMic();
    } else if (part === 'camera') await this.setCamera(place === 'here');
    else if (audioPref.on !== (place === 'here')) await this.toggleAudio();
  }

  /** This device's camera for the session's apps, or not. */
  private async setCamera(on: boolean) {
    if (on) {
      // The browser asks now, not in the middle of a meeting.
      try { (await openCamera()).getTracks().forEach((t) => t.stop()); } catch (e) { this.cameraFailed(e); return; }
    }
    this.cameraHere = on;
    if (!on) this.camera.stop();
    this.send({ t: 'camera', on });
    this.changed();
  }

  /** The session wants this device's pictures from now on, or not. */
  private sendCamera(on: boolean) {
    if (on && this.cameraHere) this.camera.start((msg) => this.sendPicture(msg), () => this.picturesBusy, (e) => { this.setCamera(false); this.cameraFailed(e); });
    else this.camera.stop();
  }

  private cameraFailed(e: any) {
    toasts.show(`The camera isn’t available: ${e?.message || e}`, 8000, 'critical');
  }

  /** Another camera was chosen in the settings. */
  restartCamera() {
    if (!this.camera.on) return;
    this.camera.stop();
    this.sendCamera(true);
  }

  private onCameraState(m: { available: boolean; used: boolean }) {
    this.cameraAvailable = m.available;
    this.cameraUsed = m.used;
    clearTimeout(this.cameraTimer);
    const off = () => this.cameraUsed && this.place('camera') === 'off';
    if (off()) this.cameraTimer = window.setTimeout(() => {
      if (off()) toasts.show('An app wants to use the camera, but no camera is selected.', 15000, 'warning', canSendCamera() ? { label: 'Use this device’s camera', run: () => { this.setPlace('camera', 'here'); } } : undefined);
    }, CAMERA_OFF_AFTER);
    this.changed();
  }

  /** Use a shared device's microphone, speakers and camera (none: stop using it). */
  async useShared(id: string, parts: SharedParts) {
    this.asked = { id, ...parts };
    clearTimeout(this.askedTimer);
    this.askedTimer = window.setTimeout(() => { this.asked = null; this.changed(); }, SHARED_WAIT);
    this.changed();
    try {
      await api.useSharedDevice(id, this.id, parts);
    } catch (e: any) {
      this.asked = null;
      toasts.show(String(e?.message || e), 5000, 'critical');
      this.changed();
    }
  }

  private onShared(m: { state: 'on' | 'lost' | 'off' } & Omit<SharedUse, 'state'>) {
    const before = this.shared, asked = this.asked;
    const { id, name, microphone, speakers, camera, state } = m;
    this.shared = state === 'off' ? null : { id, name, microphone, speakers, camera, state };
    // (Not on the way to what was chosen, as when changing devices.)
    if (!asked || state !== 'on' || (asked.id === id && asked.microphone === microphone && asked.speakers === speakers && asked.camera === camera)) this.asked = state === 'off' && asked && asked.id !== id ? asked : null;
    if (state === 'on') {
      // Its microphone instead of this one's: both would be mixed up.
      if (microphone && this.mic.on) this.mic.stop();
      if (camera && this.cameraHere) this.setCamera(false);
      if (before?.state === 'lost') toasts.show(`${name} is connected again.`, 4000, 'ok');
    } else if (before?.state === 'on' && !asked) {
      const lost = [...(speakers ? [audioPref.on ? 'Sound plays on this device again.' : 'Sound is off.'] : []), ...(microphone || camera ? [`The ${named({ microphone, camera })} ${microphone && camera ? 'are' : 'is'} off.`] : [])].join(' ');
      const own = microphone && navigator.mediaDevices ? { label: 'Use this device’s microphone', run: () => { this.setPlace('microphone', 'here'); } } : undefined;
      toasts.show(`${state === 'lost' ? `The connection to ${name} was lost.` : `${name} stopped sharing.`} ${lost}`, 15000, 'warning', own);
    }
    this.changed();
  }

  async toggleMic() {
    if (this.sharedNow()?.microphone) return this.setPlace('microphone', 'off');
    if (this.mic.on) {
      this.mic.stop();
      this.send({ t: 'mic_off' });
    } else {
      try {
        await this.startMic();
      } catch (err: any) {
        toasts.show(`The microphone isn’t available: ${err?.message || err}`, 5000, 'critical');
      }
    }
    this.changed();
  }

  /** Something goes on here that a screensaver mustn't cover: an app asks
   * for the screen to stay on (a video), a call or a recording, or an app
   * fills the screen (a game). */
  get needsScreen(): boolean {
    return this.wakeWanted || this.cameraUsed || !!this.mixer?.recording.some((r) => !r.corked) || this.fullscreenShown;
  }

  /** Keep the screen on while an app asks (idle-inhibit), via Screen Wake Lock. */
  private async wakeLock(on: boolean) {
    this.wakeWanted = on;
    if (!('wakeLock' in navigator)) return;
    if (on && !this.wakeSentinel && !this.wakeAsked && document.visibilityState === 'visible') {
      this.wakeAsked = true;
      try {
        const lock = await navigator.wakeLock.request('screen');
        // (It may not be wanted any more by now.)
        if (!this.wakeWanted) { lock.release(); return; }
        this.wakeSentinel = lock;
        lock.addEventListener('release', () => { if (this.wakeSentinel === lock) this.wakeSentinel = null; });
      } catch { /* not allowed right now */ } finally { this.wakeAsked = false; }
    } else if (!on && this.wakeSentinel) {
      this.wakeSentinel.release();
      this.wakeSentinel = null;
    }
  }

  onVisibilityChange() {
    // The browser drops wake locks when the tab is hidden; take it back.
    if (this.wakeWanted) this.wakeLock(true);
    this.updateVisible();
  }

  // ------------------------------------------------------------ tray and apps

  trayActivate(id: string, kind: 'primary' | 'secondary' | 'context', x = 0, y = 0) {
    this.send({ t: 'tray_activate', id, kind, x: Math.round(x), y: Math.round(y) });
  }

  trayScroll(id: string, delta: number, horizontal = false) {
    this.send({ t: 'tray_scroll', id, delta: Math.round(delta), horizontal });
  }

  /** The item's menu, fetched from the app. */
  trayMenu(id: string): Promise<TrayMenuItem[]> {
    return new Promise((resolve) => {
      this.trayMenuWaiters.get(id)?.([]);
      this.trayMenuWaiters.set(id, resolve);
      this.send({ t: 'tray_menu', id });
      setTimeout(() => { if (this.trayMenuWaiters.get(id) === resolve) { this.trayMenuWaiters.delete(id); resolve([]); } }, TRAY_MENU_TIMEOUT);
    });
  }

  trayMenuEvent(id: string, item: number) {
    this.send({ t: 'tray_menu_event', id, item });
  }

  /** Keep `apps` up to date while the returned function isn't called. */
  watchApps(): () => void {
    if (this.appsWatchers++ === 0) {
      const poll = () => this.send({ t: 'list_apps' });
      poll();
      this.appsTimer = window.setInterval(poll, APPS_POLL);
    }
    return () => {
      if (--this.appsWatchers === 0) clearInterval(this.appsTimer);
    };
  }

  endApp(pid: number, kill = false) {
    this.send({ t: 'app_signal', pid, kill });
  }

  private addNotification(n: AppNotification) {
    const i = this.notifications.findIndex((x) => x.id === n.id);
    if (i >= 0) this.notifications[i] = n; // replaces an earlier one
    else this.notifications = [...this.notifications, n].slice(-5);
    this.notificationList = [n, ...this.notificationList.filter((x) => x.id !== n.id)];
    clearTimeout(this.notifyTimers.get(n.id));
    // An app's own timeout closes it; ours only takes it off the screen
    // (it stays in the list). Critical ones stay until dismissed.
    if (n.timeout > 0) this.notifyTimers.set(n.id, window.setTimeout(() => this.closeNotification(n.id, 1), n.timeout));
    else if (n.timeout < 0 && n.urgency < 2) this.notifyTimers.set(n.id, window.setTimeout(() => this.hideNotification(n.id), NOTIFICATION_TIME));
    // In a background tab, the browser's own notifications (if allowed).
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      try { new Notification(n.summary || n.app, { body: n.body, icon: n.image || undefined, tag: `webde-${n.id}` }); } catch { /* not allowed here */ }
    }
    this.changed();
  }

  /** Takes a notification off the screen; it stays in the list. */
  hideNotification(id: number) {
    clearTimeout(this.notifyTimers.get(id));
    this.notifyTimers.delete(id);
    if (!this.notifications.some((x) => x.id === id)) return;
    this.notifications = this.notifications.filter((x) => x.id !== id);
    this.changed();
  }

  private dropNotification(id: number) {
    this.hideNotification(id);
    this.notificationList = this.notificationList.filter((x) => x.id !== id);
    this.changed();
  }

  /** reason: 1 expired, 2 dismissed by the user. */
  closeNotification(id: number, reason: 1 | 2) {
    this.dropNotification(id);
    this.send({ t: 'notification_closed', id, reason });
  }

  /** Dismisses every notification in the list. */
  clearNotifications() {
    for (const n of this.notificationList) this.closeNotification(n.id, 2);
  }

  notificationAction(n: AppNotification, key: string) {
    this.send({ t: 'notification_action', id: n.id, action: key });
    if (!n.resident) this.closeNotification(n.id, 2);
  }

  // ------------------------------------------------------------ apps

  spawn(cmd: string) {
    if (!this.connected) { toasts.show('WebDE isn’t connected. Try again when the connection is back.'); return; }
    this.send({ t: 'spawn', cmd });
  }
}
