// The bar's modules: every kind of widget a bar can hold, with its name,
// icon, options and view. Settings lists them from here; to add one, add
// it to MODULES (and its type to BarWidgetType). See docs/SHELLS.md.

import { useRef, useState, type ComponentType } from 'react';
import {
  AppWindow, Camera, ClipboardPaste, Clock, Columns3, Gauge, Keyboard, Layers, LayoutGrid, LayoutPanelTop, Minus, Monitor as MonitorIcon, MoveHorizontal, Music,
  Pencil as PencilIcon, Pin, Play as PlayIcon, Settings as SettingsIcon, SlidersHorizontal, SquareTerminal, Volume2, X as XIcon,
} from 'lucide-react';
import { launch, type Session } from '@webde/client';
import { cls, Icon, type LucideIcon } from '../../kit';
import { shell, useShell, type Bar, type BarWidgetType } from '../../shell/config';
import { AppIcon, ask, openMenu } from '../ui';
import { openSettings } from '../WebApps';
import { MediaWidget } from './Media';
import { SoundWidget } from './Sound';
import { addToDesktop, Elsewhere, unpin } from './apps';
import { MenuModule } from './AppMenu';
import { ClockModule } from './Clock';
import { SessionsModule } from './Sessions';
import { StatusModule } from './Status';
import { TasksModule } from './TaskManager';
import { TrayModule } from './Tray';
import { QuickModule } from './QuickSettings';
import { overview } from '../overview/state';
import { screenshot } from '../screenshot/state';
import { DesksModule } from '../windows/Desks';

/** What a module's view gets. */
export interface ModuleProps {
  /** The session shown, if any. */
  s: Session | null;
  /** The bar runs down a side of the screen. */
  vertical: boolean;
  /** The bar's thickness, in pixels. */
  size: number;
  /** This widget's options (see BarModule.options). */
  props: Record<string, unknown>;
  /** The bar it is on. */
  bar: Bar;
}

export interface BarModule {
  name: string;
  description: string;
  icon: LucideIcon;
  /** On/off options, by key, with their defaults. */
  options?: Record<string, { label: string; default: boolean }>;
  View: ComponentType<ModuleProps>;
}

export const MODULES: Record<BarWidgetType, BarModule> = {
  menu: { name: 'App menu', description: 'Installed apps, search, run commands', icon: LayoutGrid,
    options: { label: { label: 'Show label', default: false } }, View: MenuModule },
  tasks: { name: 'Task manager', description: 'An icon per app, pinned and running; hover over one to see its windows', icon: AppWindow,
    options: { windows: { label: 'A button per window', default: false }, labels: { label: 'Window titles', default: true } }, View: TasksModule },
  pinned: { name: 'Pinned apps', description: 'Your pinned apps, one click away (the task manager shows them too)', icon: Pin, View: PinnedModule },
  run: { name: 'Run box', description: 'Type a command to start it', icon: SquareTerminal, View: RunModule },
  spacer: { name: 'Spacer', description: 'Pushes the following widgets to the end', icon: MoveHorizontal, View: () => <div className="spacer" /> },
  separator: { name: 'Separator', description: 'A thin divider', icon: Minus, View: () => <div className="separator" /> },
  media: { name: 'Now playing', description: 'What an app is playing, with play/pause and skip buttons (hidden when nothing plays)', icon: Music,
    View: ({ s, vertical }) => <MediaWidget s={s} vertical={vertical} /> },
  tray: { name: 'Tray', description: 'Status icons of apps, and the running apps (including background ones)', icon: AppWindow, View: TrayModule },
  keyboard: { name: 'On-screen keyboard', description: 'Shows the phone or tablet keyboard, for typing into apps (only on touch screens)', icon: Keyboard,
    View: ({ s }) => (s && hasTouch() ? <KeyboardButton s={s} /> : null) },
  desks: { name: 'Desktops', description: 'A button per virtual desktop, to switch (shown once there are two; scroll to move along)', icon: Columns3,
    View: DesksModule },
  overview: { name: 'All windows', description: 'Shows every window side by side, to pick one (also Super+W)', icon: LayoutPanelTop,
    View: ({ vertical }) => (
      <button className="bar-btn icon overview-btn" title="Show all windows" aria-label="Show all windows" data-vertical={vertical || undefined}
        onClick={() => overview.toggle()}><Icon icon={LayoutPanelTop} /></button>
    ) },
  screenshot: { name: 'Screenshot', description: 'Captures an area, a window or the whole screen (also Print Screen)', icon: Camera,
    View: ({ vertical }) => (
      <button className="bar-btn icon" title="Take a screenshot (Print Screen)" aria-label="Take a screenshot" data-vertical={vertical || undefined}
        onClick={() => screenshot.start()}><Icon icon={Camera} /></button>
    ) },
  quick: { name: 'Quick settings', description: 'Sound, microphone, Do not disturb, streaming quality, sessions and log out in one panel (scroll to change the volume)',
    icon: SlidersHorizontal, View: QuickModule },
  sound: { name: 'Sound', description: 'Volume of the session and of each app, and the microphone (scroll to change the volume)', icon: Volume2,
    View: ({ s, vertical }) => <SoundWidget s={s} vertical={vertical} /> },
  status: { name: 'Status', description: 'The connection, with stream statistics, clipboard sync and links to settings', icon: Gauge,
    options: { stats: { label: 'Statistics in the bar', default: false } }, View: StatusModule },
  sessions: { name: 'Sessions', description: 'Switch, create and move sessions', icon: Layers, View: SessionsModule },
  clock: { name: 'Clock', description: 'Time and date, with a calendar', icon: Clock,
    options: { seconds: { label: 'Seconds', default: false }, date: { label: 'Date', default: false } }, View: ClockModule },
  clipboard: { name: 'Clipboard sync', description: 'Send the browser clipboard to apps now (the status menu does this too)', icon: ClipboardPaste,
    View: ({ s }) => (
      <button className="bar-btn icon" disabled={!s} title="Send this browser’s clipboard to apps. It’s also sent whenever this tab comes back to the front."
        onClick={() => s?.syncClipboardFromBrowser(true)}><Icon icon={ClipboardPaste} /></button>
    ) },
  settings: { name: 'Settings', description: 'Opens the settings', icon: SettingsIcon,
    View: () => <button className="bar-btn icon" title="Settings" onClick={() => openSettings()}><Icon icon={SettingsIcon} /></button> },
};

/** A widget option's value: its own, else the module's default. */
export function option(type: BarWidgetType, props: Record<string, unknown> | undefined, key: string): boolean {
  const v = props?.[key];
  return v !== undefined ? !!v : !!MODULES[type]?.options?.[key]?.default;
}

// ------------------------------------------------------------ small modules

/** The device has a touch screen (so maybe no physical keyboard). */
export const hasTouch = () => navigator.maxTouchPoints > 0;

/** Shows or hides the on-screen keyboard (for typing into apps). */
export function KeyboardButton({ s, className = 'bar-btn icon' }: { s: Session; className?: string }) {
  return (
    <button className={cls(className, s.vkbd && 'open')} title={s.vkbd ? 'Hide the keyboard' : 'Show the keyboard'}
      // Keep focus (and the keyboard) where it is: on the hidden textarea.
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => s.showKeyboard(!s.vkbd)}>
      <Icon icon={Keyboard} />
    </button>
  );
}

function PinnedModule({ s, bar }: ModuleProps) {
  const pinned = useShell().pinned;
  // The task manager (as icons) shows pinned apps already.
  if (bar.widgets.some((w) => w.type === 'tasks' && !option('tasks', w.props, 'windows'))) return null;
  return (
    <div className="pinned">
      {pinned.map((p) => (
        <button key={p.id} className="bar-btn icon pinned-app" title={p.name} onClick={() => launch(s, p.cmd, p.name, p.icon)}
          onContextMenu={(e) => openMenu(e, [
            { label: 'Open', icon: PlayIcon, action: () => launch(s, p.cmd, p.name, p.icon) },
            { label: 'Add to the desktop', icon: MonitorIcon, action: () => addToDesktop(p) },
            { label: 'Rename…', icon: PencilIcon, action: async () => {
              const name = await ask('Rename', p.name, 'Rename');
              if (name) shell.update((c) => { c.pinned = c.pinned.map((x) => (x.id === p.id ? { ...x, name } : x)); return c; });
            } },
            { separator: true },
            { label: 'Unpin from the bar', icon: XIcon, danger: true, action: () => unpin(p.id) },
          ])}>
          <AppIcon name={p.icon} label={p.name} size={20} />
          <Elsewhere cmd={p.cmd} icon={p.icon} dot />
        </button>
      ))}
    </div>
  );
}

function RunModule({ s, vertical }: ModuleProps) {
  const [v, setV] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  if (vertical) return null;
  return (
    <form className="run" onSubmit={(e) => {
      e.preventDefault();
      if (v.trim()) s?.spawn(v.trim());
      setV('');
      ref.current?.blur();
    }}>
      <input ref={ref} value={v} onChange={(e) => setV(e.target.value)} placeholder="Run a command" aria-label="Run a command" autoComplete="off" spellCheck={false} />
    </form>
  );
}
