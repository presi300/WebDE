// The server's JSON API (see src/server/api/).

import { look } from './look';
import type { SharedDevice, SharedParts } from './sharing';

export interface SessionInfo {
  id: string;
  name: string;
  created: number;
  state: 'running' | 'starting';
  /** False when it's stuck (its main loop doesn't run) or frozen. */
  responding?: boolean;
  pid?: number;
  wayland_display?: string;
  x_display?: number | null;
  /** Open connections (tabs) to the session. */
  attached: number;
  /** Who has it open: one per tab. */
  viewers?: SessionViewer[];
  /** When the page showing it last sent a still of it (see `sendPreview`); null: none yet. */
  preview_at?: number | null;
  /** Build of WebDE the session runs. */
  build?: string;
  /** A mobile (phone-style) session. */
  mobile?: boolean;
  /** The AI assistant whose own session it is; null: the user's. */
  assistant_name?: string | null;
  /** Names of its running apps (app ids and program names, lowercase). */
  apps?: string[];
  /** Its apps one by one: root process and names. */
  app_groups?: { pid: number; names: string[]; windows: number }[];
}

/** A tab that has a session open: whose, from where, since when. */
export interface SessionViewer {
  /** Its device (login) id, and that device's name. */
  device: string;
  name: string | null;
  kind: 'local' | 'kiosk' | 'device' | 'ticket' | null;
  /** The device asking (this browser, maybe another of its tabs). */
  this_device: boolean;
  /** When it connected (seconds since 1970). */
  since: number;
  /** The address it connects from; null from the server itself. */
  addr: string | null;
  /** Over Tailscale: whose device it is, and the relay it goes through. */
  tailnet: { user: string; device: string; relay: string | null } | null;
}

/** What a session uses now (GET /api/sessions/usage). */
export interface SessionUsage {
  rss_kb: number;
  /** CPU in % of the whole machine since the last reading; null the first time. */
  cpu: number | null;
  processes: number;
}

/** One process, as the system monitor shows it (GET /api/monitor). */
export interface ProcessStat {
  pid: number; ppid: number; name: string;
  /** Its command line (WebDE's user's processes only). */
  cmd: string;
  /** When it started: with the pid, which process this is. */
  start: number;
  /** WebDE's user's (others' can't be ended). */
  mine: boolean;
  /** % of the whole machine. */
  cpu: number; rss_kb: number;
  /** Disk bytes read and written a second (WebDE's user's processes only). */
  io_bps: number; threads: number;
  /** The session it runs in, and its app there (the app's root pid). */
  session: string | null; app: number | null;
  role: 'server' | 'compositor' | null;
}

/** An app of a session, for the system monitor. */
export interface MonitorApp {
  pid: number; label: string | null; icon: string | null; names: string[]; windows: number; cpu: number; rss_kb: number;
}

export interface MonitorSession {
  id: string; name: string; state: string; responding?: boolean; mobile?: boolean; attached: number; viewers: SessionViewer[];
  down_bps: number; up_bps: number; down_total: number; up_total: number;
  compositor: { pid: number; cpu: number; rss_kb: number } | null;
  apps: { cpu: number; rss_kb: number; processes: number };
  groups: MonitorApp[];
}

export interface MonitorDisk {
  name: string; model: string; size: number; ssd?: boolean; removable?: boolean;
  read_bps: number; write_bps: number; busy: number | null;
  mounts: { mount: string; fs: string; total: number; used: number }[];
}

/** The system monitor's numbers (rates over `interval` seconds; 0 the first time). */
export interface MonitorStats {
  interval: number;
  system: {
    cpu: number; cores: number[]; ncpu: number; cpu_model: string; mhz: number;
    processes: number; threads: number; load: number[]; uptime: number;
    mem_total_kb: number; mem_available_kb: number; mem_cached_kb: number; swap_total_kb: number; swap_free_kb: number;
    net_rx_bps: number; net_tx_bps: number;
    gpu: { busy: number; vram_used: number | null; vram_total: number | null; driver: string | null } | null;
    temps: { cpu?: number; gpu?: number; disk?: number };
    disks: MonitorDisk[];
    hostname: string;
  };
  webde: { pid: number; cpu: number; rss_kb: number; uptime: number; version: string; build: string; tabs: number };
  sessions: MonitorSession[];
  processes: ProcessStat[];
}

/** A session that stopped (it crashed, or the computer restarted) and
 * can be started again with its apps and windows. */
export interface RestorableSession {
  id: string;
  name: string;
  /** When its layout was saved (Unix seconds). */
  saved: number;
  mobile?: boolean;
  /** Its apps' names. */
  apps: string[];
}

export interface App {
  id: string;
  name: string;
  exec: string;
  icon: string;
  comment: string;
  /** What kind of app it is ("Web Browser"), or empty. */
  generic_name: string;
  /** More words it's found by. */
  keywords: string[];
  /** freedesktop.org categories ("AudioVideo", "Game"…). */
  categories: string[];
  /** It runs in a terminal: `exec` goes after `api.apps`'s `terminal`. */
  terminal: boolean;
  /** Its own actions ("New private window"), in its order. */
  actions?: { name: string; exec: string }[];
}

export type Quality = 'auto' | 'best' | 'high' | 'balanced' | 'low';
/** `same`: that of everything else. */
export type GamesQuality = 'same' | Quality;
export type VideoEncoder = 'auto' | 'vaapi' | 'vulkan' | 'x264' | 'off';
/** One that video is really encoded with. */
export type EncoderUsed = Exclude<VideoEncoder, 'auto' | 'off'>;
/** `auto`: HEVC for games, videos and full-screen windows, where it can be. */
export type VideoCodec = 'auto' | 'h264' | 'hevc';

export interface StreamSettings {
  quality: Quality;
  /** Of games, videos and full-screen windows. */
  games_quality: GamesQuality;
  video: VideoEncoder;
  codec: VideoCodec;
  max_fps: number;
  max_kbps: number;
  /** When windows move: smoothness or sharpness first. */
  prefer: Prefer;
  /** When a window being resized is told its new size. */
  resize: Resize;
  /** The share of the screen's pixels apps render at, 0.25 to 1 (applied
   * by the page, see prefs.ts). */
  resolution?: Resolution;
  /** Enlarge full-screen games and videos with FSR 1 (by the page, see
   * enlarge.js). */
  sharp_upscaling: boolean;
  /** How sound is sent: Opus at high, standard or low quality, or
   * uncompressed (also what browsers without Opus get). */
  sound: Sound;
}

/** What a browser sets for games, videos and full-screen windows alone; what
 * isn't there is as for everything else. (Their quality is
 * `StreamSettings.games_quality`.) */
export interface GamesStream {
  max_fps?: number;
  /** The share of its pixels a full-screen window is sent with, 0.25 to 1;
   * the page enlarges it. What the game draws stays as it is. */
  resolution?: Resolution;
  codec?: VideoCodec;
  max_kbps?: number;
}

export type Sound = 'uncompressed' | 'high' | 'standard' | 'low';

/** A share of the screen's pixels, 0.25 to 1. */
export type Resolution = number;

export type Resize = 'auto' | 'live' | 'pause' | 'release';

export type Prefer = 'sharpness' | 'balanced' | 'smoothness';

/** The server's config.toml (src/config.rs). */
export interface ServerConfig {
  listen: string;
  /** Networks also served, by name; `*`: every one. */
  networks: string[];
  tls: boolean;
  /** Use Tailscale where it's installed. */
  tailscale: boolean;
  /** Manage VPN connections through NetworkManager. */
  network_manager: boolean;
  /** Only these tailnet users may reach WebDE over Tailscale (empty: anyone). */
  tailnet_users: string[];
  tls_cert: string | null;
  tls_key: string | null;
  apps: string[];
  session: {
    gpu: boolean;
    render_node: string | null;
    xwayland: boolean;
    /** X11 apps draw at the screen's scale. */
    sharp_x11: boolean;
    audio: boolean;
    /** Apps see a camera: a browser's. */
    camera: boolean;
    dbus: boolean;
    dbus_forward: string[];
    drop_dir: string;
    screenshot_dir: string;
    check_damage: boolean;
    /** Bringing back a session that crashed or was stopped by a shutdown. */
    restore: 'ask' | 'always' | 'never';
    /** Apps the page offers to close on this computer's desktop first. */
    single_instance_apps: string[];
  };
  keyboard: { layout: string; variant: string; options: string; model: string };
  stream: StreamSettings;
  /** Defaults for each browser's own settings. */
  browser: BrowserDefaults;
  log_level: LogLevel;
  /** Other devices may log in with one-time links. */
  device_links: boolean;
  /** How long a login through a login service lasts (hours). */
  ticket_hours: number;
  /** A paired device unused this long locks (days). */
  lock_after_days: number;
  /** The kiosk locks after this long without input (minutes). */
  kiosk_lock_minutes: number;
}

export interface BrowserDefaults {
  command_key: 'auto' | 'ctrl' | 'super';
  sound: boolean;
  echo_cancellation: boolean;
  noise_suppression: boolean;
  auto_gain: boolean;
}

/** Where a setting's value comes from (src/settings.rs). */
export type SettingSource = 'builtin' | 'defaults' | 'env' | 'user' | 'flag';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug' | 'trace';

export interface LogFile { name: string; size: number; modified: number }
export interface CrashReport extends LogFile { session?: string; summary: string; reason: string }
export interface Logs { dir: string; logs: LogFile[]; crashes: CrashReport[] }

export interface ConfigInfo {
  path: string;
  /** System defaults file, if any. */
  defaults_file: string | null;
  /** Your choices (config.toml): only what differs from the defaults. */
  user: Record<string, unknown>;
  effective: ServerConfig;
  /** The system's defaults: what Reset goes back to. */
  defaults: ServerConfig;
  /** Where each setting's value comes from, by dotted name. */
  sources: Record<string, SettingSource>;
  /** Deployment settings the system sets: not changeable in Settings. */
  locked: string[];
  version: string;
  /** The server's build ID (see `describeBuild`). */
  build?: string;
  runtime_dir: string;
  /** Started from the login screen: the shell can log out. */
  logout?: boolean;
  /** This machine's screen shows WebDE (the login session's kiosk). */
  kiosk?: boolean;
}

export interface KioskPointer {
  accel_profile: 'adaptive' | 'flat';
  speed: number;
  natural_scroll: boolean;
  left_handed: boolean;
  scroll_factor: number;
  tap: boolean;
  disable_while_typing: boolean;
}

export interface KioskSettings {
  mouse: KioskPointer;
  touchpad: KioskPointer;
  keyboard: { layout: string; variant: string; options: string; repeat_delay: number; repeat_rate: number };
  outputs: { name: string; mode: string; scale: number; adaptive_sync: boolean; enabled: boolean }[];
  shortcuts: { keys: string; action: 'logout' | 'screen_off' | 'command'; command: string }[];
}

export interface KioskInfo {
  available: boolean;
  settings: KioskSettings;
  outputs?: { name: string; description: string; active: boolean; scale: number; adaptive_sync: boolean; current: string | null; modes: string[] }[];
  inputs?: { name: string; type: string }[];
}

/** A logged-in browser (see Settings → Devices & login). */
export interface DeviceInfo {
  id: string;
  name: string;
  /** local: a browser on this machine; kiosk: this machine's screen;
   *  ticket: logged in through a login service. */
  kind: 'local' | 'kiosk' | 'device' | 'ticket';
  browser: string;
  created: number;
  last_seen: number;
  /** The browser asking. */
  current: boolean;
  /** Sessions it has open now. */
  open: number;
  /** ok, locked (needs the password) or setup (no password yet). */
  state: LockState;
  /** Its lock time (seconds; 0: doesn't lock), and whether it's its own. */
  lock_after: number;
  lock_custom: boolean;
  /** Last used (the kiosk: last input). */
  active: number;
  /** Logged in through a login service: as whom, how, and until when (0: no end). */
  user?: string;
  method?: string;
  service?: string;
  expires: number;
  /** Connected over Tailscale: whose device it is (from `tailscale whois`),
   *  and the relay of Tailscale's it goes through (a region, like `fra`),
   *  null when connected directly. */
  tailnet: { user: string; device: string; relay: string | null } | null;
}

/** Tailscale on the server (Settings → Remote access). */
export interface TailscaleStatus {
  /** off (the `tailscale` setting), missing (not installed), down
   *  (tailscaled not running), or tailscaled's own state. */
  state: 'off' | 'missing' | 'down' | 'running' | 'needslogin' | 'needsmachineauth' | 'stopped' | 'starting' | 'nostate';
  version: string;
  /** The server's MagicDNS name. */
  name: string;
  addrs: string[];
  tailnet: string;
  magic_dns: boolean;
  /** HTTPS certificates are on in the tailnet. */
  https: boolean;
  login_url: string;
  /** WebDE's user may change tailscaled's settings. */
  operator: boolean;
  user: string;
  cert: 'none' | 'getting' | 'ok' | 'failed';
  cert_error: string;
  error: string;
  /** Names that reach WebDE with Tailscale's certificate. */
  served: string[];
}

/** A VPN connection of NetworkManager's on the server. */
export interface VpnInfo {
  name: string;
  uuid: string;
  /** wireguard, or vpn (a VPN plugin's: OpenVPN and the like). */
  kind: 'wireguard' | 'vpn';
  /** Its network interface (WireGuard's even when not connected). */
  interface: string;
  /** activated, activating, deactivating, or '' when not connected. */
  state: string;
}

/** One of the server's networks. */
export interface NetworkInfo {
  name: string;
  addrs: string[];
  kind: 'tailscale' | 'wireguard' | 'virtual' | 'network';
}

/** What this browser knows the server by: a certificate it trusts
 * (`tailscale`, or the user's `own`), one WebDE made (`self-signed`), a
 * proxy's, or `none` (plain HTTP). `local`: it's on the server itself. */
export type Certificate = 'tailscale' | 'own' | 'self-signed' | 'proxy' | 'none' | 'local';

export interface Networks {
  networks: NetworkInfo[];
  /** The one this browser came by. */
  here: string | null;
  /** Whether WebDE listens on every address. */
  listen: boolean;
  /** (Not from an older server.) */
  certificate?: Certificate;
}

export type LockState = 'ok' | 'locked' | 'setup';
/** Where the WebDE password comes from: none yet, set in WebDE, or the config. */
export type PasswordSource = 'none' | 'stored' | 'config';

export interface Me {
  device: DeviceInfo;
  local: boolean;
  state: LockState;
  password: PasswordSource;
  /** The kiosk after wrong passwords: when it may try again. */
  retry_at: number;
  min_password: number;
}

/** A refused password: why, and what follows. */
export class PasswordError extends Error {
  constructor(message: string, public unpaired = false, public left?: number, public retryAt?: number) { super(message); }
}

/** An AI assistant that may use WebDE (over MCP). Times in seconds since
 * 1970. */
export interface AssistantInfo {
  id: string;
  name: string;
  created: number;
  /** When it last asked for something (0: never). */
  used: number;
  /** When its key ends unless it's used. */
  expires: number;
  /** It asked for something just now. */
  working: boolean;
  /** It may ask to use the user's own sessions. */
  user_sessions: boolean;
}

/** Agent programs on the server that the chat can be with, and those that
 * lack what lets it talk to them. */
export interface ChatPrograms {
  found: {
    name: string;
    command: string;
    /** What logs in to it, in a terminal. */
    login: string | null;
    /** WebDE installed it. */
    installed: { id: string; version: string } | null;
  }[];
  missing: { name: string; needs: string }[];
  /** What goes before a command to run it in a terminal; null: there's none. */
  terminal: string | null;
  /** The installation that runs, or the last that did. */
  install: {
    id: string; name: string; command: string; step: 'download' | 'unpack' | 'npm' | 'wait';
    /** Bytes; `size`: of all, where it's known. */
    done: number; size: number | null; ended: boolean; error: string | null;
  } | null;
}

/** An agent program that can be installed on the server. */
export interface ProgramOffer {
  id: string; name: string; version: string; by: string; license: string; license_url: string | null;
  /** Its download's, in bytes; null: not known before. */
  size: number | null;
  /** From npm. */
  npm: boolean;
  /** Why it can't be had on this server. */
  problem: string | null;
  /** The version WebDE installed, if it did. */
  installed: string | null;
  /** It's on the server already, not by WebDE. */
  elsewhere: boolean;
}

/** Where assistants connect: on the server itself, and from other devices
 * (likeliest to work first). */
export interface AssistantAddresses { here: string; there: string[] }

/** A login service (WebDE-auth) this WebDE trusts. */
export interface LoginService {
  id: string;
  name: string;
  url: string;
  paired: number;
}

/** Where a browser that isn't logged in can log in. */
export interface LoginOption {
  name: string;
  url: string;
  instance: string;
}

export interface DeviceLink {
  urls: string[];
  /** SVG of the first URL. */
  qr: string | null;
  /** The same login as a code to type on the device's login page
   *  (`K7QM-4XPA-9TZC`): one use between the two. */
  code: string;
  expires: number;
  /** False when WebDE listens on loopback only. */
  reachable: boolean;
}

/** The server wants a login (the page shows how). */
export class LoginNeeded extends Error {
  constructor(public local: boolean, public services: LoginOption[] = [], public origins: string[] = []) { super('log in first'); }
}

const shellPath = (id?: string) => (id ? `shell/${encodeURIComponent(id)}` : 'shell');

/** What was asked for ahead (`askAhead`), until the first call that wants it. */
const ahead = new Map<string, Promise<Response | null>>();

/** Ask for these now (paths under /api/), so that they're there, or on their
 * way, when they're first wanted: on a slow connection, each thing that's asked
 * for only after another was answered adds a wait. */
export function askAhead(...paths: string[]) {
  for (const path of paths) ahead.set(path, fetch(`/api/${path}`, { headers: { 'X-WebDE': '1' } }).then((r) => (r.ok ? r : null), () => null));
}

/** Drop what nobody has asked for yet: it may have changed by then. */
export function forgetAhead() {
  ahead.clear();
}

async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  if (method === 'GET') {
    signal?.throwIfAborted();
    const early = ahead.get(path);
    ahead.delete(path);
    const givenUp = (s: AbortSignal) => new Promise<never>((_, reject) => s.addEventListener('abort', () => reject(s.reason)));
    // (Without an answer, it's asked again, for its error.)
    const res = early && await (signal ? Promise.race([early, givenUp(signal)]) : early);
    if (res) return answer<T>(res);
  } else forgetAhead();
  return answer<T>(await fetch(`/api/${path}`, {
    method,
    // The header marks requests from our page (the server refuses changes
    // without it).
    headers: body === undefined ? { 'X-WebDE': '1' } : { 'X-WebDE': '1', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  }));
}

const shaderPath = (file: string) => `shaders/${file.split('/').map(encodeURIComponent).join('/')}`;

/** The JSON the server answered, or its error. */
async function answer<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.error === 'login') {
    throw new LoginNeeded(!!data.local, Array.isArray(data.services) ? data.services : [], Array.isArray(data.origins) ? data.origins : []);
  }
  // Locked (or no password yet): the page reloads into the unlock screen.
  if (res.status === 401 && (data.error === 'locked' || data.error === 'setup')) throw new LoginNeeded(false);
  if ((res.status === 403 || res.status === 429) && (data.unpaired || data.left !== undefined || data.retry_at !== undefined || /password/i.test(data.error || ''))) {
    throw new PasswordError(data.error || 'Incorrect password.', !!data.unpaired, data.left, data.retry_at);
  }
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  me: () => call<Me>('GET', 'me'),
  unlock: (password: string) => call('POST', 'unlock', { password }),
  setPassword: (newPassword: string, current?: string) => call('POST', 'password', { new: newPassword, ...(current !== undefined ? { current } : {}) }),
  active: () => call('POST', 'active', {}),
  setLockAfter: (id: string, secs: number, password: string) => call('POST', `devices/${id}`, { lock_after: secs, password }),
  devices: () =>
    call<{ devices: DeviceInfo[]; reachable: boolean; services: LoginService[]; device_links: boolean; password: PasswordSource; lock_defaults: { device: number; kiosk: number } }>('GET', 'devices'),
  pairCode: () => call<{ code: string; instance: string; expires: number }>('POST', 'login-services'),
  unpair: (id: string) => call('DELETE', `login-services/${id}`),
  tailscale: () => call<TailscaleStatus>('GET', 'tailscale'),
  /** Make WebDE's user tailscaled's operator (asks for an admin's password). */
  allowTailscale: () => call('POST', 'tailscale/allow'),
  /** Start logging the server in: Tailscale's login page ('' when already in). */
  tailscaleLogin: () => call<{ url: string }>('POST', 'tailscale/login'),
  /** The server's networks, and the one this browser came by. */
  networks: () => call<Networks>('GET', 'networks'),
  /** NetworkManager's VPN connections; `vpns` null (and why) without it. */
  vpns: () => call<{ vpns: VpnInfo[] | null; error?: string }>('GET', 'vpns'),
  connectVpn: (uuid: string, up: boolean) => call('POST', `vpns/${uuid}/${up ? 'up' : 'down'}`),
  removeVpn: (uuid: string) => call('DELETE', `vpns/${uuid}`),
  /** A WireGuard `.conf`, as a connection named `name` (not connected). */
  importVpn: (name: string, conf: string) => call<{ uuid: string }>('POST', 'vpns/import', { name, conf }),
  addDevice: (name: string) => call<DeviceLink>('POST', 'devices', { name }),
  renameDevice: (id: string, name: string) => call('POST', `devices/${id}`, { name }),
  removeDevice: (id: string) => call('DELETE', `devices/${id}`),
  assistants: () => call<{ assistants: AssistantInfo[]; addresses: AssistantAddresses; password: PasswordSource }>('GET', 'assistants'),
  /** Let an assistant in: `key` is what it logs in with, told only now. */
  chatPrograms: () => call<ChatPrograms>('GET', 'assistants/programs'),
  /** Asks the network: only when the user looks for them. */
  programOffers: () => call<{ offers: ProgramOffer[] }>('GET', 'assistants/programs/offers'),
  /** Begins it (or an update): `chatPrograms` says how it goes. `version`: the one that was shown. */
  installProgram: (id: string, version: string, password: string) => call('POST', 'assistants/programs', { id, version, password }),
  /** Also stops installing it. */
  removeProgram: (id: string) => call('DELETE', `assistants/programs/${id}`),
  addAssistant: (name: string, password: string) => call<{ id: string; name: string; key: string; addresses: AssistantAddresses }>('POST', 'assistants', { name, password }),
  changeAssistant: (id: string, what: { name?: string; user_sessions?: boolean }) => call('POST', `assistants/${id}`, what),
  removeAssistant: (id: string) => call('DELETE', `assistants/${id}`),
  logs: () => call<Logs>('GET', 'logs'),
  sessions: (signal?: AbortSignal) => call<{ sessions: SessionInfo[]; restorable?: RestorableSession[]; build: string; host_apps?: string[]; single_instance_apps?: string[]; server_start?: string; shared_devices?: SharedDevice[]; chat?: boolean; shell_saved?: string }>('GET', 'sessions', undefined, signal),
  /** Use a shared device's microphone, speakers and camera in a session (none: stop). */
  useSharedDevice: (id: string, session: string, parts: SharedParts) => call('POST', `shared-devices/${id}/use`, { session, ...parts }),
  /** What each session uses now, by id (it reads every process: ask only while it's shown). */
  sessionUsage: () => call<{ usage: Record<string, SessionUsage> }>('GET', 'sessions/usage'),
  createSession: (name?: string, mobile = false) => call<SessionInfo>('POST', 'sessions', { ...(name ? { name } : {}), ...(mobile ? { mobile } : {}) }),
  renameSession: (id: string, name: string) => call('POST', `sessions/${id}`, { name }),
  endSession: (id: string) => call('DELETE', `sessions/${id}`),
  /** Start a stopped session again from its saved layout. */
  restoreSession: (id: string) => call<SessionInfo>('POST', `sessions/${id}/restore`),
  /** Forget a stopped session's saved layout. */
  forgetLayout: (id: string) => call('DELETE', `sessions/${id}/layout`),
  /** Close apps in a session (by `SessionInfo.apps` names). */
  closeApps: (id: string, body: { names?: string[]; pids?: number[]; mode?: 'close' | 'term' | 'kill' }) => call('POST', `sessions/${id}/close-apps`, body),
  /** The system monitor's numbers. */
  monitor: () => call<MonitorStats>('GET', 'monitor'),
  /** End one of WebDE's user's processes (`kill`: at once, unsaved work lost). */
  endProcess: (pid: number, start: number, kill = false) => call('POST', 'monitor/end', { pid, start, kill }),
  /** Ask single-instance apps running outside WebDE to quit. */
  closeHostApps: (names: string[]) => call('POST', 'host-apps/close', { names }),
  /** End the login WebDE is the desktop of. */
  logout: () => call('POST', 'logout', {}),
  config: () => call<ConfigInfo>('GET', 'config'),
  /** Change settings: only what changes; null goes back to the default. */
  patchConfig: (patch: Record<string, unknown>) => call<ConfigInfo>('PATCH', 'config', patch),
  kiosk: () => call<KioskInfo>('GET', 'kiosk'),
  /** A picture (PNG) of the kiosk's screen. Only the kiosk itself may ask. */
  kioskScreenshot: async (): Promise<Blob> => {
    const res = await fetch('/api/kiosk/screenshot', { method: 'POST', headers: { 'X-WebDE': '1' } });
    return res.ok ? res.blob() : answer<never>(res);
  },
  /** Save a screenshot on the server, in its screenshots folder
   * (`session.screenshot_dir`). Where it went: a name that's taken gets a
   * number. */
  saveScreenshot: async (png: Blob, name: string) => answer<{ path: string }>(await fetch('/api/screenshots', {
    method: 'POST', headers: { 'X-WebDE': '1', 'X-Name': encodeURIComponent(name) }, body: png,
  })),
  saveKiosk: (k: KioskSettings) => call<{ ok: boolean }>('PUT', 'kiosk', k),
  /** A shell's system defaults and your changes. Without an id, the
   * default shell's (`[shell]`, shell.json); other shells pass their own
   * (`[shells.<id>]`, shell-<id>.json; see docs/SHELLS.md). */
  shell: (id?: string) => call<{ defaults: Record<string, unknown>; user: Record<string, unknown>; saved: string }>('GET', shellPath(id)),
  /** Change your changes to a shell's settings: a JSON merge patch (see
   * `patch`), so that what other pages changed meanwhile stays. Answers
   * with all of them, and when they were saved. */
  changeShell: (change: Record<string, unknown>, id?: string) => call<{ user: Record<string, unknown>; saved: string }>('PATCH', shellPath(id), change),
  /** Replace all your changes to a shell's settings: only what differs from
   * the defaults. */
  saveShell: (changes: Record<string, unknown>, id?: string) => call('PUT', shellPath(id), changes),
  /** What a locked device may know of the default shell's settings, for its
   * login screen: `login`, and some of `theme`. Only what's set: not the
   * shell's built-in defaults. */
  loginScreen: () => call<Record<string, unknown>>('GET', 'login-screen'),
  /** `terminal`: what goes before a command to run it in one, such as the
   * `exec` of an app that's `terminal`; null: there's none. */
  apps: () => call<{ apps: App[]; terminal: string | null }>('GET', 'apps'),
  /** The wallpapers installed on the server (`wallpaperUrl` shows one). */
  wallpapers: () => call<{ name: string; path: string }[]>('GET', 'wallpapers'),
  /** The user's own shaders on the server: text files the page writes and
   * draws. `shader` comes with the other files it's made of, by where they
   * are, and says which pictures it draws with. For `addShader` the parts are
   * seen from the new one; it gives its file. (`pictures`: some follow, so it
   * gets a folder.) */
  shaders: () => call<{ name: string; file: string }[]>('GET', 'shaders'),
  shader: (file: string) => call<{ code: string; parts: Record<string, string>; pictures: string[] }>('GET', shaderPath(file)),
  addShader: (name: string, code: string, parts: Record<string, string> = {}, pictures = false) => call<{ file: string }>('POST', 'shaders', { name, code, parts, pictures }).then((r) => r.file),
  saveShader: (file: string, code: string, parts: Record<string, string> = {}) => call('PUT', shaderPath(file), { code, parts }),
  shaderPicture: async (file: string): Promise<Blob> => {
    const res = await fetch(`/api/${shaderPath(file)}`, { headers: { 'X-WebDE': '1' } });
    return res.ok ? res.blob() : answer<Blob>(res);
  },
  saveShaderPicture: async (file: string, picture: Blob) => {
    await answer(await fetch(`/api/${shaderPath(file)}`, { method: 'PUT', headers: { 'X-WebDE': '1', 'Content-Type': 'application/octet-stream' }, body: picture }));
  },
  /** Rejects, with the reason, when the file isn't a picture `wallpaperUrl`
   * can show. */
  checkWallpaper: async (path: string) => {
    const res = await fetch(`${wallpaperUrl(path)}&size=64`);
    if (!res.ok) await answer<never>(res);
  },
};

/** How `wallpaperUrl`s start. */
export const WALLPAPER_URL = '/api/wallpaper?path=';

/** URL of a picture on the server, for a wallpaper: at most 4K; add
 * `&size=<pixels>` for a smaller one (its longest side). */
export const wallpaperUrl = (path: string) => WALLPAPER_URL + encodeURIComponent(path);

/** The sizes the server makes big icons smaller to. */
const ICON_SIZES = [96, 192];

/** URL of an icon by theme name or app id, from the icon theme that `look`
 * has now (a component showing one listens to `look`). `size`: how big it's
 * shown, in CSS pixels; without, it comes as big as it is. */
export const iconUrl = (name: string, size?: number) => {
  const query = new URLSearchParams();
  if (look.value.iconTheme) query.set('theme', look.value.iconTheme);
  // (One of few sizes: the browser has it already where it's shown next.)
  const pixels = size && ICON_SIZES.find((s) => s >= size * devicePixelRatio);
  if (pixels) query.set('size', String(pixels));
  return `/api/icon/${encodeURIComponent(name)}${`${query}` && `?${query}`}`;
};

/** A session's still, the one sent at `at` (so a newer one isn't cached as it). */
export const previewUrl = (id: string, at: number) => `/api/sessions/${encodeURIComponent(id)}/preview?t=${at}`;

/** A request kept alive past the page's end carries at most this much
 *  (browsers' limit for all of them together is 64 KB). */
const KEEPALIVE_MAX = 60_000;

/** Send the server a still of session `id`'s desktop (an image). `leaving`:
 *  the page is closing, so the request outlives it when it's small enough. */
export async function sendPreview(id: string, image: Blob, leaving = false): Promise<void> {
  await fetch(`/api/sessions/${encodeURIComponent(id)}/preview`, {
    method: 'POST', headers: { 'X-WebDE': '1', 'Content-Type': image.type }, body: image,
    keepalive: leaving && image.size <= KEEPALIVE_MAX,
  });
}
