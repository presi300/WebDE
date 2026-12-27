// The desktop behind the windows: wallpaper, icons and widgets.

import { useRef, useState } from 'react';
import {
  Camera as CameraIcon, Image as ImageIcon, LayoutDashboard as LayoutDashboardIcon, LayoutGrid as LayoutGridIcon, LayoutPanelTop as LayoutPanelTopIcon, Pencil as PencilIcon, Play as PlayIcon,
  Plus as PlusIcon, Settings as SettingsIcon, SquareTerminal as SquareTerminalIcon, X as XIcon,
} from 'lucide-react';
import { manager, launch as launchApp } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { shell, uid, useShell, type DesktopIcon } from '../shell/config';
import { wallpaperCss } from '../shell/wallpapers';
import { Tile } from '@webde/kit';
import { AppIcon, ask, openMenu, type MenuItem } from './ui';
import { Elsewhere } from './bar';
import { WidgetBoard } from './widgets/Board';
import { drag } from './widgets/drag';
import { picker } from './widgets/state';
import { openSettings } from './WebApps';
import { overview } from './overview/state';
import { screenshot } from './screenshot/state';
import { saver } from './saver/state';

/** `bare`: the wallpaper only (mobile sessions have a home screen instead). */
export function Desktop({ bare = false }: { bare?: boolean }) {
  const cfg = useShell();
  useEmitter(manager);
  // (An animated wallpaper is behind the desktop: saver/Backdrop.tsx.)
  useEmitter(saver);
  const [selected, setSelected] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);

  const desktopMenu: MenuItem[] = [
    { label: 'Show all windows', icon: LayoutPanelTopIcon, shortcut: 'Super+W', action: () => overview.set(true) },
    { label: 'Take a screenshot…', icon: CameraIcon, shortcut: 'Print Screen', action: () => screenshot.start() },
    { separator: true },
    { label: 'Add a shortcut…', icon: PlusIcon, action: () => addShortcut() },
    { label: 'Add widgets…', icon: LayoutDashboardIcon, action: () => picker.open('desktop') },
    { separator: true },
    { label: cfg.desktop.showIcons ? 'Hide icons' : 'Show icons', icon: LayoutGridIcon, action: () => shell.update((c) => { c.desktop.showIcons = !c.desktop.showIcons; return c; }) },
    { label: 'Change wallpaper…', icon: ImageIcon, action: () => openSettings(undefined, 'theme.wallpaper') },
    { label: 'Settings…', icon: SettingsIcon, action: () => openSettings() },
  ];

  return (
    <div ref={area} className="desktop-bg" style={{ background: saver.drawn === cfg.theme.wallpaper ? 'none' : wallpaperCss(cfg.theme.wallpaper) }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) { setSelected(null); manager.active?.focus(null); }
      }}
      onContextMenu={(e) => { if (e.target === e.currentTarget && !bare) openMenu(e, desktopMenu); }}>
      {!bare && <WidgetBoard place="desktop" />}
      {!bare && cfg.desktop.showIcons && cfg.desktop.icons.map((i) => (
        <Icon key={i.id} icon={i} size={cfg.desktop.iconSize} selected={selected === i.id} select={() => setSelected(i.id)} />
      ))}
    </div>
  );
}

async function addShortcut() {
  const cmd = await ask('Command to run', '', 'Next');
  if (!cmd) return;
  const name = await ask('Name', cmd.split(/\s+/)[0], 'Add');
  if (name === null) return;
  shell.update((c) => {
    c.desktop.icons.push({ id: uid(), name: name || cmd, cmd, icon: cmd.split(/\s+/)[0], x: 16, y: 16 });
    c.desktop.showIcons = true;
    return c;
  });
}

function Icon({ icon, size, selected, select }: { icon: DesktopIcon; size: number; selected: boolean; select: () => void }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const launch = () => launchApp(manager.active, icon.cmd, icon.name, icon.icon);
  const x = pos?.x ?? icon.x, y = pos?.y ?? icon.y;
  return (
    <Tile className={`desk-icon${selected ? ' selected' : ''}`} style={{ left: x, top: y, width: size + 40 }} selected={selected}
      label={icon.name} media={<AppIcon name={icon.icon} label={icon.name} size={size} />} badge={<Elsewhere cmd={icon.cmd} icon={icon.icon} dot />}
      openOn="double" onOpen={launch}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        select();
        manager.active?.focus(null);
        drag(e, (dx, dy) => setPos({ x: Math.max(0, icon.x + dx), y: Math.max(0, icon.y + dy) }), (moved) => {
          if (!moved) return;
          setPos((p) => {
            if (p) {
              // Snap to an 8 px grid.
              const snap = (v: number) => Math.round(v / 8) * 8;
              shell.update((c) => { c.desktop.icons = c.desktop.icons.map((i) => (i.id === icon.id ? { ...i, x: snap(p.x), y: snap(p.y) } : i)); return c; });
            }
            return null;
          });
        });
      }}
      onContextMenu={(e) => { select(); openMenu(e, [
        { label: 'Open', icon: PlayIcon, action: launch },
        { label: 'Rename…', icon: PencilIcon, action: async () => {
          const name = await ask('Rename', icon.name, 'Rename');
          if (name) shell.update((c) => { c.desktop.icons = c.desktop.icons.map((i) => (i.id === icon.id ? { ...i, name } : i)); return c; });
        } },
        { label: 'Change command…', icon: SquareTerminalIcon, action: async () => {
          const cmd = await ask('Command', icon.cmd, 'Save');
          if (cmd) shell.update((c) => { c.desktop.icons = c.desktop.icons.map((i) => (i.id === icon.id ? { ...i, cmd } : i)); return c; });
        } },
        { separator: true },
        { label: 'Remove from desktop', icon: XIcon, danger: true, action: () => shell.update((c) => { c.desktop.icons = c.desktop.icons.filter((i) => i.id !== icon.id); return c; }) },
      ]); }} />
  );
}
