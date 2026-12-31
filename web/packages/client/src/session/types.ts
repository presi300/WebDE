// The session's data as the shell sees it: windows, and what the host
// reports (sound levels, media players, tray items, notifications, file
// dialogs). Types only, besides the title bar height.

import type { SharedParts } from '../sharing';
import type { EncoderUsed, StreamSettings } from '../api';

export const TITLEBAR_H = 32;

export interface Rect { x: number; y: number; w: number; h: number }
export interface Size { w: number; h: number }

/** The canvas and input area of a native window, owned by the session. */
export interface Surface {
  clip: HTMLDivElement;
  canvas: HTMLCanvasElement;
  hit: HTMLDivElement;
  /** How many of the screen's pixels the worker was told it covers (full
   * screen; otherwise 0 × 0). */
  fills?: { w: number; h: number };
  /** The window's last picture from before the connection was lost, under the
   * canvas until that has one. */
  still?: HTMLCanvasElement;
}

export type WinKind = 'toplevel' | 'popup' | 'override' | 'layer' | 'web';

/** Half or a quarter of the screen a window is snapped to. */
export type Tile = 'left' | 'right' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** The screen edges a tile touches (xdg_toplevel's: top 1, bottom 2, left
 * 4, right 8), for the app. */
export const TILE_EDGES: Record<Tile, number> = {
  left: 1 | 2 | 4, right: 1 | 2 | 8, 'top-left': 1 | 4, 'top-right': 1 | 8, 'bottom-left': 2 | 4, 'bottom-right': 2 | 8,
};

export interface Win {
  id: number;
  kind: WinKind;
  title: string;
  appId?: string;
  icon?: string;
  x: number;
  y: number;
  z: number;
  /** What the host was last told about whether it can be seen. */
  hiddenSent?: boolean;
  maximized: boolean;
  /** Fills the screen: no title bar, the bars hide while it's focused. */
  fullscreen: boolean;
  /** It became full screen behind another window: the browser follows when
   * it comes to the front. */
  fsBehind?: boolean;
  fsRestore?: Rect & { maximized: boolean; tiled?: Tile | null };
  /** The virtual desktop it's on (0 first; -1 every desktop). */
  desk: number;
  /** Snapped to half or a quarter of the screen (see Session.tile). */
  tiled?: Tile | null;
  minimized: boolean;
  /** In a browser tab of its own: the desktop only lists it. */
  inOwnTab?: boolean;
  /** Where and how it goes back to the desktop from there. */
  comesBack?: { size: Size | null; maximized: boolean; tiled: Tile | null };
  /** In its own tab: the app asked to be full screen. (It fills the tab
   * either way.) */
  askedFull?: boolean;
  /** It goes with an app's drag and drop: the pointer reaches what's below. */
  carried?: boolean;
  /** Size shown while resizing or maximized (before the client follows). */
  sizeOverride: Size | null;
  /** Resizing, not live: the app hasn't drawn the size shown, so its last
   * frame is stretched to it and dimmed (see move.ts). */
  preview?: boolean;
  /** Server-side decorations: the web title bar is drawn. */
  ssd: boolean;
  parent?: number;
  centerOn?: number | null;
  restore?: Rect;
  anchor?: { edges: number; right: number; bottom: number; active: boolean } | null;
  limits?: { minW: number; minH: number; maxW: number; maxH: number };
  /** Window geometry within the surface (logical px). */
  geo: Rect | null;
  /** Surface size (logical px). */
  surf: Size | null;
  /** Input region box within the surface. */
  input: Rect | null;
  /** Frame size in device px, as drawn. */
  bw: number;
  bh: number;
  modal?: boolean;
  sentX?: number | null;
  sentY?: number | null;
  /** Popup position relative to the parent's geometry. */
  px?: number;
  py?: number;
  /** Layer surfaces (wlr-layer-shell): background, bottom, top, overlay
   * (0–3), and whether it takes the keyboard. Placed at ox/oy. */
  layer?: number;
  keyboard?: 'none' | 'exclusive' | 'on_demand';
  /** X11 override-redirect position, or a layer surface's, on the desktop. */
  ox?: number;
  oy?: number;
  x11?: boolean;
  surface?: Surface;
  /** From before the connection was lost: the session hasn't said yet that
   * it's still there. */
  stale?: boolean;
  /** Web window: which shell app it shows. */
  web?: { app: string; props?: Record<string, unknown> };
  /** A shell window with unsaved work: asked before it's closed. False: not
   * now (it asks the user, and closes itself). */
  mayClose?: () => boolean;
  /** Bumped to ring the bell (shake). */
  bell: number;
  /** Mobile: the size last asked for to fill the screen (fillScreen). */
  fitAsked?: string;
  /** Check at the next geometry that it fits the desktop (fitDesktop). */
  fitPending?: boolean;
}

export type Status = 'connecting' | 'open' | 'offline' | 'replaced' | 'ended';

export interface NetStats {
  bw_kbps: number;
  rtt_ms: number;
  min_rtt_ms: number;
  congested: boolean;
  /** How much later than `min_rtt_ms` the link answers by itself (mobile
   * data's radio: unevenly), and the most that got through in a second
   * lately (kbit/s). Absent from sessions before them. */
  spread_ms?: number;
  carried_kbps?: number;
  prefs?: StreamSettings;
  /** What encodes the video being sent, whatever the setting says (null: no
   * video lately; undefined: the session is from before it told). */
  encoder?: EncoderUsed | null;
  /** The last slowdown (null: none lately; undefined: the session is from
   * before it could tell). */
  slow?: Slow | null;
}

/** What slowed the session down (src/session/slow.rs). `window`: whose
 * frames showed it; `ago`: seconds. */
export interface Slow { cause: SlowCause; sure: boolean; window: number | null; ago: number }
export type SlowCause = 'gpu' | 'cpu' | 'encoder' | 'network' | 'browser' | 'screen' | 'app' | 'webde';

export type MixerTarget = 'sink' | 'source' | 'sink_input' | 'source_output';

export interface MixerLevel { volume: number; mute: boolean }

/** An app's sound stream (playing, or recording). */
export interface MixerStream extends MixerLevel {
  id: number;
  name: string;
  title?: string | null;
  icon?: string | null;
  pid?: number | null;
  corked: boolean;
}

/** Another device whose microphone, speakers or camera the session uses. 'lost':
 * its connection was, and it may come back. */
export interface SharedUse extends SharedParts { id: string; name: string; state: 'on' | 'lost' }

/** Where the session's sound plays, or its microphone or camera is: this device, none,
 * or a shared device's id. */
export type SoundPlace = 'here' | 'off' | (string & {});

export interface MixerState {
  output: MixerLevel | null;
  input: MixerLevel | null;
  apps: MixerStream[];
  recording: MixerStream[];
}

/** An app's shortcut (the GlobalShortcuts portal), as the host keeps it. */
export interface AppShortcut {
  id: string;
  /** Its keys, as the shell's are written ("Ctrl+Alt+KeyT"); "" for none. */
  keys: string;
  /** How they read ("Ctrl+Alt+T"). */
  label: string;
  /** What it does, in the app's words. */
  description: string;
  /** A running app has it: its keys are caught. */
  active: boolean;
}

/** An app's kept shortcuts. App ids are a Flatpak's (or the desktop file's
 * name); apps the portal can't name share "". */
export interface AppShortcuts {
  app: string;
  shortcuts: AppShortcut[];
}

/** An app asking for shortcuts: each with what it does, the keys it
 * suggests (the XDG shortcuts spec: "CTRL+ALT+t"), and keys kept from
 * before (null: new). */
export interface AppShortcutsRequest {
  id: number;
  app: string;
  shortcuts: { id: string; description: string; preferred: string; keys: string | null }[];
}

/** A question for the user whether an app may do something (the Access
 * portal), such as using the camera. */
export interface AccessRequest {
  id: number;
  /** Its id, as in AppShortcuts ("": the portal can't name it). */
  app: string;
  /** In the portal's words. */
  title: string;
  subtitle: string;
  body: string;
  /** It's about the camera. */
  camera: boolean;
  /** The buttons' words ("": the usual ones). */
  allow: string;
  deny: string;
  choices: { id: string; label: string; options: [string, string][]; default: string }[];
}

/** An AI assistant at work in the session (over MCP), or asking to be. */
export interface AssistantState {
  /** One works here (else there's only a question). */
  on: boolean;
  name?: string;
  /** The session is the assistant's own, not the user's. */
  own?: boolean;
  /** What the user lets it do: see `assistantGo`. */
  go?: AssistantGo;
  /** It waits until the user has been still this long (s). */
  wait?: number;
  /** The last things it did, oldest first (`at`: ms since 1970). */
  log?: { at: number; text: string }[];
  /** Where it last pointed, in a window's surface. */
  at?: { id: number; x: number; y: number } | null;
  /** It asks to use the user's session: answer with `assistantMay`. */
  asks?: { n: number; name: string };
}
export type AssistantGo = 'on' | 'paused' | 'stopped';

/** An app that wants to share the screen (the ScreenCast portal). */
export interface ScreenRequest {
  id: number;
  /** Its id, as in AppShortcuts ("": the portal can't name it). */
  app: string;
  /** With the pointer in the picture. */
  cursor: boolean;
}

export interface FileDialogReq {
  id: number;
  /** The window that asked, if the app said which. */
  window?: number | null;
  mode: 'open' | 'save' | 'save_files';
  app: string;
  title: string;
  accept: string | null;
  multiple: boolean;
  directory: boolean;
  filters: { name: string; globs: string[]; mimes: string[] }[];
  filter: number | null;
  choices: { id: string; label: string; options: [string, string][]; default: string }[];
  folder: string | null;
  name: string | null;
  file: string | null;
  /** save_files: the names to save. */
  files?: string[];
  home: string;
}

export interface MediaPlayer {
  /** Its D-Bus name. */
  id: string;
  /** The player's name (Identity) and desktop entry. */
  app: string;
  desktop: string;
  status: 'Playing' | 'Paused' | 'Stopped' | '';
  title: string;
  artist: string;
  album: string;
  /** Cover: data: or web URL. */
  art: string | null;
  /** Seconds. */
  length: number | null;
  position: number | null;
  rate: number;
  can_play: boolean;
  can_pause: boolean;
  can_next: boolean;
  can_prev: boolean;
  can_seek: boolean;
}

export interface TrayItem {
  id: string;
  title: string;
  app: string;
  /** Passive (hidden unless asked), Active or NeedsAttention. */
  status: string;
  /** data: URL, or null. */
  icon: string | null;
  tooltip: string;
  menu: boolean;
  item_is_menu: boolean;
}

export interface TrayMenuItem {
  id: number;
  label: string;
  separator: boolean;
  enabled: boolean;
  toggle: string;
  checked: boolean;
  children: TrayMenuItem[];
}

export interface RunningApp {
  pid: number;
  name: string;
  exe: string;
  icon: string;
  processes: number;
  memory_kb: number;
  windows: { id: number; title: string }[];
}

export interface AppNotification {
  id: number;
  app: string;
  summary: string;
  body: string;
  /** data: URL, or null. */
  image: string | null;
  actions: { key: string; label: string }[];
  /** 0 low, 1 normal, 2 critical. */
  urgency: number;
  /** ms; -1 default, 0 never. */
  timeout: number;
  resident: boolean;
  /** When it came (ms since 1970, the server's clock). */
  time: number;
}
