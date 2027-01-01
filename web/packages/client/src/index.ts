// The WebDE client library: what a shell is built on. It talks to the
// server (the JSON API) and to sessions (the wire protocol, in a network
// worker), draws app windows into canvases, sends them input, plays their
// sound and forwards controllers, and manages the windows (placement,
// stacking, maximize, fitting). A shell draws everything around them: bars,
// menus, the desktop, its settings.
//
// No React here: React shells use the hooks in ./react.
//
// Getting started: `installErrorReporting()`, `installGlobalInput()`, then
// `manager` restores this tab's sessions; each `Session` holds its
// windows (`wins`) and notifies its subscribers on changes. A shell calls
// `setPrompts()` to ask questions its own way, and sets `look` so apps
// match it. See docs/SHELLS.md.

// The server's JSON API.
export {
  api, askAhead, forgetAhead, iconUrl, LoginNeeded, PasswordError, previewUrl, sendPreview, WALLPAPER_URL, wallpaperUrl,
  type App, type ConfigInfo, type DeviceInfo, type DeviceLink, type NetworkInfo, type Networks, type Certificate, type TailscaleStatus, type VpnInfo, type KioskInfo, type KioskPointer,
  type KioskSettings, type LogLevel, type LoginOption, type LoginService, type AssistantAddresses, type AssistantInfo, type ChatPrograms, type ProgramOffer, type Logs, type Me,
  type MonitorApp, type MonitorDisk, type MonitorSession, type MonitorStats, type ProcessStat,
  type PasswordSource, type Prefer, type SessionInfo, type SessionUsage, type SessionViewer, type GamesQuality, type GamesStream, type Quality, type Resize, type ServerConfig, type SettingSource, type Sound, type StreamSettings, type EncoderUsed, type VideoCodec, type VideoEncoder,
} from './api';

// Which build of WebDE runs.
export { describeBuild, parseBuild, type Build } from './build';

// Sessions and their windows.
export { manager, isPhone } from './session/manager';
export {
  type AccessRequest, type AssistantGo, type AssistantState, type AppNotification, type AppShortcut, type AppShortcuts, type AppShortcutsRequest, type FileDialogReq, type MediaPlayer, type MixerLevel, type MixerStream, type MixerTarget, type ScreenRequest,
  type RunningApp, type Session, type TrayItem, type TrayMenuItem, type Win,
} from './session/Session';
export { returnFocusToApp } from './session/Session';
export { LOST_AFTER } from './session/connection';
export { installGlobalInput } from './session/globalInput';
export { setWindowPolicy, type WindowPolicy, type DesktopInfo, type Point } from './session/policy';
export { TILE_EDGES, TITLEBAR_H, type Rect, type Size, type Slow, type SlowCause, type Tile } from './session/types';
export { launch, elsewhere } from './session/apps';
export { playerPosition } from './session/media';

// Settings this browser keeps for itself.
export { clampResolution, loadResolution, loadStreamPrefs, ownResolution, saveResolution, saveStreamPrefs, type Resolution } from './session/prefs';
export { streamPrefs } from './session/streamPrefs';
export { isMac, keyPrefs, type CmdKey } from './session/keys';
export { addShortcuts, parseShortcuts, runsCommands, shortcutsFile, type ShortcutsFile } from './session/shortcutFile';
export { canBeAppShortcut, comboOf, fromXdgTrigger, keyCodes, keyNames, shortcuts, type Binding, type Mod, type ShellAction, type ShortcutContext, type Step } from './session/shortcuts';
export { canDecodeHevc } from './codecs';
export { effectiveStreamPrefs, serverSettings } from './session/prefs';
export { audioDevices, audioPref, canDecodeOpus, canPickOutput, devicePrefs, saveDevicePrefs, type DevicePrefs, type Devices } from './session/audio';
export { canSendCamera } from './session/camera';
export { canShareScreen } from './session/screens';
export { EVDEV } from './session/evdev';

// This device's microphone, speakers and camera, for a session on another device.
export { named, sharing, type SharedDevice, type SharedParts } from './sharing';

// The chat with an agent program on the server.
export { chat, type ChatItem, type ChatQuestion, type Conversation } from './chat';

// Files apps copied or drag, for this device.
export { describeFiles, downloadFiles, type OfferedFiles } from './downloads';

// What the shell supplies: its look (for apps), its dialogs.
export { look, type Look } from './look';
export { setPrompts, type Prompts, type Choice } from './prompts';

// The protocol version this library speaks (checked against the server's).
export { PROTOCOL } from './protocol';

// Where the page runs.
export { kiosk, forwardControllers } from './kiosk';
export { isFullscreen, toggleFullscreen } from './fullscreen';
export { ownTab } from './session/ownTab';

// Plumbing: change notifiers, toasts, errors, settings trees.
export { Emitter, toasts, type ToastAction, type ToastTone } from './store';
export { installErrorReporting, reportError } from './log';
export { applyPatch, atPath, diff, equal, getPath, merge, patch } from './tree';
