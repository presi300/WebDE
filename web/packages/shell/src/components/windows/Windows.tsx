// Window frames: the web title bar and borders around app windows (and
// shell windows like Settings), plus popups and X11 menus.

import { lazy, memo, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import {
  Activity as ActivityIcon, AppWindow as AppWindowIcon, Bot, CodeXml, Camera as CameraIcon, Expand as ExpandIcon, Gamepad2 as GamepadIcon, Minus as MinusIcon, PanelLeft as PanelLeftIcon,
  PanelRight as PanelRightIcon, Settings as SettingsIcon, Square as SquareIcon, SquareArrowOutUpRight as OwnTabIcon, Undo2 as BackIcon, X as XIcon,
} from 'lucide-react';
import { Icon, TitleBar, type LucideIcon } from '@webde/kit';
import { type FileDialogReq, type Session, type Win } from '@webde/client';
import { useShell } from '../../shell/config';
import { AppIcon, openMenu, type MenuItem } from '../ui';
import { AssistantMark } from '../Assistant';
import { gamePanel } from '../games/state';
import { deskMenu } from './Desks';
import { offersOwnTab } from './OwnTab';
import { screenshot } from '../screenshot/state';
import { WebApp } from '../WebApps';

// Seldom needed: loaded when first shown.
const WindowFileDialog = lazy(() => import('../dialogs/FileDialog').then((m) => ({ default: m.WindowFileDialog })));

/** Whether a file dialog is shown on the window that asked for it: one
 * that's here. A phone's screen has no room beside it anyway. */
export function onWindow(s: Session, d: FileDialogReq): boolean {
  const w = d.window ? s.wins.get(d.window) : undefined;
  return !!w && w.kind === 'toplevel' && !w.inOwnTab && !s.mobile;
}

/** Puts a window's session-owned canvas and input area into the frame. */
function SurfaceHost({ w }: { w: Win }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, clip = w.surface?.clip;
    if (!el || !clip) return;
    el.appendChild(clip);
    return () => { if (clip.parentNode === el) el.removeChild(clip); };
  }, [w.surface]);
  return <div ref={ref} className="surface-host" />;
}

function Popups({ s, parent }: { s: Session; parent: number }) {
  return <>{s.popupsOf(parent).map((p) => <Popup key={p.id} s={s} w={p} />)}</>;
}

function Popup({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  // Popup position is relative to the parent's window geometry, which is
  // exactly the parent's content box.
  return (
    <div className="content popup" style={{ left: w.px, top: w.py, width: size.w, height: size.h }}>
      <SurfaceHost w={w} />
      <AssistantMark s={s} w={w} />
      <Popups s={s} parent={w.id} />
    </div>
  );
}

export function Override({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  return (
    <div className={`content popup override ${w.carried ? 'carried' : ''}`} style={{ left: w.ox, top: w.oy, width: size.w, height: size.h }}>
      <SurfaceHost w={w} />
      <AssistantMark s={s} w={w} />
    </div>
  );
}

/** Stacking of layer surfaces: background and bottom under the windows,
 * top and overlay over them (X11 menus stay above all). */
const LAYER_Z = [1, 2, 40000, 45000];

export function LayerSurface({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  return (
    <div className={`content layer-surface layer-${w.layer ?? 2}`}
      style={{ left: w.ox, top: w.oy, width: size.w, height: size.h, zIndex: LAYER_Z[w.layer ?? 2] }}>
      <SurfaceHost w={w} />
      <Popups s={s} parent={w.id} />
    </div>
  );
}

/** Icons of the shell's own windows. */
export const WEB_ICONS: Record<string, LucideIcon> = { settings: SettingsIcon, monitor: ActivityIcon, screenshot: CameraIcon, shader: CodeXml, chat: Bot };

// xdg_toplevel resize edges: top=1 bottom=2 left=4 right=8
const EDGES: [string, number][] = [['t', 1], ['b', 2], ['l', 4], ['r', 8], ['tl', 5], ['tr', 9], ['bl', 6], ['br', 10]];

function windowMenu(s: Session, w: Win): MenuItem[] {
  const close: MenuItem = { label: 'Close', icon: XIcon, danger: true, action: () => s.close(w) };
  if (w.inOwnTab) {
    return [
      { label: 'Go to its tab', icon: OwnTabIcon, action: () => s.focus(w.id) },
      { label: 'Return to the desktop', icon: BackIcon, action: () => s.endOwnTab(w) },
      { separator: true },
      close,
    ];
  }
  // (A dialog in its window's own tab: no desktop to arrange it on.)
  if (s.ownWindow !== null) return [close];
  return [
    { label: 'Minimize', icon: MinusIcon, action: () => s.minimize(w, true) },
    { label: w.maximized ? 'Restore' : 'Maximize', icon: SquareIcon, action: () => s.maximize(w, !w.maximized) },
    ...(w.kind === 'toplevel' || w.kind === 'web' ? [
      { label: 'Left half', icon: PanelLeftIcon, checked: w.tiled === 'left', action: () => s.tile(w, w.tiled === 'left' ? null : 'left') },
      { label: 'Right half', icon: PanelRightIcon, checked: w.tiled === 'right', action: () => s.tile(w, w.tiled === 'right' ? null : 'right') },
      ...(w.tiled && w.tiled !== 'left' && w.tiled !== 'right' ? [{ label: 'Restore size', icon: SquareIcon, action: () => s.tile(w, null) }] : []),
    ] : []),
    ...(!s.mobile && (w.kind === 'toplevel' || w.kind === 'web') ? [deskMenu(s, w)] : []),
    { label: w.fullscreen ? 'Leave full screen' : 'Full screen', icon: ExpandIcon, action: () => s.setFullscreen(w, !w.fullscreen) },
    ...(w.fullscreen ? [{ label: 'Game settings…', icon: GamepadIcon, shortcut: 'Super+G', action: () => { s.focus(w.id); gamePanel.set(true); } }] : []),
    ...(offersOwnTab(s, w) ? [{ label: 'Open in its own tab', icon: OwnTabIcon, action: () => s.openOwnTab(w) }] : []),
    ...(!w.minimized && s.onDesk(w) ? [{ label: 'Take a screenshot', icon: CameraIcon, action: () => screenshot.window(s, w) }] : []),
    { separator: true },
    close,
  ];
}

export { windowMenu };

export const WindowFrame = memo(function WindowFrame({ s, w, focused, blocked, ver }: { s: Session; w: Win; focused: boolean; blocked: boolean; ver: number }) {
  void ver; // re-render when the window changes
  const theme = useShell().theme;
  const ref = useRef<HTMLDivElement>(null);
  const size = s.contentSize(w);

  // System bell: shake.
  useEffect(() => {
    const el = ref.current;
    if (!w.bell || !el) return;
    el.classList.remove('bell');
    void el.offsetWidth; // restart the animation
    el.classList.add('bell');
  }, [w.bell]);

  const titlebar = s.hasTitlebar(w);
  const inset = s.fullscreenInset(w);
  const asks = s.fileDialogOf(w);
  const fit = s.fitScale(w);
  const cls = ['window', w.kind === 'web' ? 'web' : '', focused ? 'focused' : '', w.ssd ? '' : 'csd',
    w.maximized || w.fullscreen ? 'maximized' : '', w.fullscreen ? 'fullscreen' : '', w.minimized ? 'minimized' : '', s.onDesk(w) ? '' : 'off-desk', blocked ? 'blocked' : '', w.preview ? 'resize-preview' : '', w.carried ? 'carried' : ''].join(' ');

  const icon = w.kind === 'web' ? <Icon icon={WEB_ICONS[w.web?.app ?? ''] ?? AppWindowIcon} size={14} /> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={16} />;

  return (
    <div ref={ref} className={cls} data-id={w.id} style={{ left: w.x, top: w.y, zIndex: w.z, ...(fit < 1 ? { transform: `scale(${fit})`, transformOrigin: '0 0' } : {}) }}
      onPointerDownCapture={(e) => {
        s.focus(w.id);
        // Alt+drag / Alt+right-drag on shell windows (app windows handle
        // it on their surface).
        if (w.kind === 'web' && e.altKey && (e.button === 0 || e.button === 2)) {
          e.preventDefault();
          e.stopPropagation();
          s.altGesture(w, e);
        }
      }}
      onContextMenuCapture={(e) => { if (e.altKey && w.kind === 'web') e.preventDefault(); }}>
      {titlebar && (
        <TitleBar title={w.title} icon={icon} focused={focused} maximized={w.maximized} canMinimize={s.ownWindow === null}
          buttons={{ style: theme.buttonStyle, placement: theme.buttons }} align={theme.titleAlign === 'center' ? 'center' : 'start'}
          onMinimize={() => s.minimize(w, true)} onMaximize={() => s.maximize(w, !w.maximized)} onClose={() => s.close(w)}
          onPointerDown={(e) => {
            if ((e.target as Element).closest('button') || e.button !== 0) return;
            s.beginMove(w, e);
          }}
          onDoubleClick={(e) => {
            if ((e.target as Element).closest('button')) return;
            if (theme.titleDoubleClick === 'minimize') s.minimize(w, true);
            else if (theme.titleDoubleClick !== 'none') s.maximize(w, !w.maximized);
          }}
          onContextMenu={(e) => openMenu(e, windowMenu(s, w))} />
      )}
      <div className="content" style={{ width: size.w, height: size.h, borderWidth: `${inset.y}px ${inset.x}px` }}>
        {w.kind === 'web' ? <div className="web-content"><WebApp s={s} w={w} /></div> : <SurfaceHost w={w} />}
        {w.preview && <div className="resize-icon"><AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={48} /></div>}
        <AssistantMark s={s} w={w} />
        <Popups s={s} parent={w.id} />
      </div>
      {titlebar && !w.maximized && EDGES.map(([cls, edges]) => (
        <div key={cls} className={`resize ${cls}`} onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          s.beginResize(w, edges, e);
        }} />
      ))}
      {asks && onWindow(s, asks) && <Suspense fallback={null}><WindowFileDialog key={asks.id} s={s} w={w} d={asks} active={focused} /></Suspense>}
    </div>
  );
});
