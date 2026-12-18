// The desktop behind the windows: wallpaper, icons and widgets.

import { useRef, useState } from 'react';
import {
  Camera as CameraIcon, Image as ImageIcon, LayoutDashboard as LayoutDashboardIcon, LayoutGrid as LayoutGridIcon, LayoutPanelTop as LayoutPanelTopIcon, Pencil as PencilIcon, Play as PlayIcon,
  Plus as PlusIcon, Settings as SettingsIcon, SquareTerminal as SquareTerminalIcon, X as XIcon,
} from 'lucide-react';
import { slowNow, slowShort } from './Slowdown';
import { manager, launch as launchApp } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { DESKTOP_WIDGET_INFO, WALLPAPERS, shell, timeFormat, uid, useShell, type DesktopIcon, type DesktopWidget, type DesktopWidgetType } from '../shell/config';
import { Tile } from '../kit';
import { AppIcon, ask, openMenu, type MenuItem } from './ui';
import { Elsewhere, useNow } from './bar';
import { openSettings } from './WebApps';
import { overview } from './overview/state';
import { screenshot } from './screenshot/state';

export function wallpaperCss(w: string): string {
  if (WALLPAPERS[w]) return WALLPAPERS[w];
  if (/^(https?:|data:|\/)/.test(w)) return `center / cover no-repeat url("${w.replace(/"/g, '%22')}"), #111`;
  return w || WALLPAPERS.aurora;
}

/** Drag something with the pointer; `onMove` gets the offset from the start. */
function drag(e: React.PointerEvent, onMove: (dx: number, dy: number) => void, onEnd: (moved: boolean) => void) {
  const sx = e.clientX, sy = e.clientY;
  let moved = false;
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    onMove(dx, dy);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    onEnd(moved);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

/** `bare`: the wallpaper only (mobile sessions have a home screen instead). */
export function Desktop({ bare = false }: { bare?: boolean }) {
  const cfg = useShell();
  useEmitter(manager);
  const [selected, setSelected] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);

  const desktopMenu: MenuItem[] = [
    { label: 'Show all windows', icon: LayoutPanelTopIcon, shortcut: 'Super+W', action: () => overview.set(true) },
    { label: 'Take a screenshot…', icon: CameraIcon, shortcut: 'Print Screen', action: () => screenshot.start() },
    { separator: true },
    { label: 'Add a shortcut…', icon: PlusIcon, action: () => addShortcut() },
    ...(Object.keys(DESKTOP_WIDGET_INFO) as DesktopWidgetType[]).map((t) => ({
      label: `Add ${DESKTOP_WIDGET_INFO[t].name.toLowerCase()} widget`, icon: LayoutDashboardIcon, action: () => addDesktopWidget(t),
    })),
    { separator: true },
    { label: cfg.desktop.showIcons ? 'Hide icons' : 'Show icons', icon: LayoutGridIcon, action: () => shell.update((c) => { c.desktop.showIcons = !c.desktop.showIcons; return c; }) },
    { label: 'Change wallpaper…', icon: ImageIcon, action: () => openSettings(undefined, 'theme.wallpaper') },
    { label: 'Settings…', icon: SettingsIcon, action: () => openSettings() },
  ];

  return (
    <div ref={area} className="desktop-bg" style={{ background: wallpaperCss(cfg.theme.wallpaper) }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) { setSelected(null); manager.active?.focus(null); }
      }}
      onContextMenu={(e) => { if (e.target === e.currentTarget && !bare) openMenu(e, desktopMenu); }}>
      {!bare && cfg.desktop.widgets.map((w) => <DesktopWidgetView key={w.id} w={w} />)}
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

export function addDesktopWidget(type: DesktopWidgetType) {
  shell.update((c) => {
    c.desktop.widgets.push({ id: uid(), type, x: 120 + c.desktop.widgets.length * 24, y: 80 + c.desktop.widgets.length * 24, props: type === 'note' ? { text: '' } : {} });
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

function DesktopWidgetView({ w }: { w: DesktopWidget }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Negative coordinates count from the right/bottom edge.
  const style: React.CSSProperties = pos ? { left: pos.x, top: pos.y } : {
    ...(w.x < 0 ? { right: -w.x } : { left: w.x }),
    ...(w.y < 0 ? { bottom: -w.y } : { top: w.y }),
  };
  const remove = () => shell.update((c) => { c.desktop.widgets = c.desktop.widgets.filter((x) => x.id !== w.id); return c; });
  return (
    <div ref={ref} className={`desk-widget k-panel kind-${w.type}`} style={style}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target as Element).closest('textarea, button')) return;
        const el = ref.current!, parent = el.parentElement!.getBoundingClientRect(), r = el.getBoundingClientRect();
        const ox = r.left - parent.left, oy = r.top - parent.top;
        manager.active?.focus(null);
        drag(e, (dx, dy) => setPos({ x: Math.max(0, ox + dx), y: Math.max(0, oy + dy) }), (moved) => {
          if (!moved) return;
          setPos((p) => {
            if (p) {
              // Keep widgets near the right/bottom edge anchored there (the
              // screen size may differ next time).
              const right = parent.width - (p.x + r.width), bottom = parent.height - (p.y + r.height);
              const nx = right < p.x ? -Math.round(right) : Math.round(p.x);
              const ny = bottom < p.y ? -Math.round(bottom) : Math.round(p.y);
              shell.update((c) => { c.desktop.widgets = c.desktop.widgets.map((x) => (x.id === w.id ? { ...x, x: nx, y: ny } : x)); return c; });
            }
            return null;
          });
        });
      }}
      onContextMenu={(e) => openMenu(e, [{ label: 'Remove widget', icon: XIcon, danger: true, action: remove }])}>
      {w.type === 'clock' && <ClockFace />}
      {w.type === 'note' && <Note w={w} />}
      {w.type === 'stats' && <StreamMonitor />}
    </div>
  );
}

function ClockFace() {
  const now = useNow(10_000);
  return (
    <>
      <div className="big-clock">{now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...timeFormat(shell.get().theme) })}</div>
      <div className="big-date">{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</div>
    </>
  );
}

function Note({ w }: { w: DesktopWidget }) {
  const [text, setText] = useState(String(w.props?.text ?? ''));
  return (
    <textarea className="note" value={text} placeholder="Write something…" spellCheck={false}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => shell.update((c) => { c.desktop.widgets = c.desktop.widgets.map((x) => (x.id === w.id ? { ...x, props: { ...x.props, text } } : x)); return c; })} />
  );
}

export function StreamMonitor() {
  const s = manager.active;
  useEmitter(s);
  if (!s) return <div className="k-weak">No session is shown.</div>;
  const n = s.net, slow = slowNow(s);
  return (
    <div className="monitor">
      <div className="monitor-title">{s.name}</div>
      <dl>
        <dt>Frames</dt><dd>{s.stats.fps} fps{s.stats.video ? ' (video)' : ''}</dd>
        {s.stats.decodeMs != null && <><dt>Video decoding</dt><dd>{s.stats.decodeMs} ms/frame</dd></>}
        <dt>Received</dt><dd>{s.stats.kbps < 1024 ? `${s.stats.kbps.toFixed(0)} KiB/s` : `${(s.stats.kbps / 1024).toFixed(1)} MiB/s`}</dd>
        {n && <><dt>Link estimate</dt><dd>{n.bw_kbps >= 1000 ? `${(n.bw_kbps / 1000).toFixed(1)} Mbit/s` : `${n.bw_kbps} kbit/s`}</dd></>}
        {n && <><dt>Latency</dt><dd>{n.rtt_ms.toFixed(0)} ms (base {n.min_rtt_ms.toFixed(0)}){n.congested ? ' · congested' : ''}</dd></>}
        {slow && <><dt>Slowed down by</dt><dd className="monitor-slow">{slowShort(slow, s)}</dd></>}
      </dl>
    </div>
  );
}
