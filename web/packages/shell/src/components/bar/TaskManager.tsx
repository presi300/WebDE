// The window list. By default an icon per app, as in KDE and macOS:
// pinned and running apps together, a mark for each window; hovering
// shows the app's windows, clicking starts the app, brings its window
// forward or (several) lists them. As an option, a button per window.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Pin as PinIcon, PinOff as PinOffIcon, Plus as PlusIcon, X } from 'lucide-react';
import { launch, type App, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { anchorOf, cls, IconButton, Popover, type Anchor } from '../../kit';
import { useShell } from '../../shell/config';
import { drawThumbnail } from '../thumb';
import { AppIcon, openMenu, type MenuItem } from '../ui';
import { windowMenu } from '../Windows';
import { appGroups, Elsewhere, loadApps, pin, unpin, type AppGroup } from './apps';
import type { ModuleProps } from './modules';

/** Hovering this long over an app shows its windows. */
const HOVER_OPEN_MS = 400;
/** Leaving it (or its windows) for this long hides them: time to move
 * the pointer from the icon to the previews. */
const HOVER_CLOSE_MS = 250;
/** Previews are drawn again this often while shown. */
const PREVIEW_REFRESH_MS = 1000;
/** Previews' width. */
const PREVIEW_W = 220;

export function TasksModule({ s, vertical, props }: ModuleProps) {
  if (props.windows) return <WindowList s={s} labels={props.labels !== false && !vertical} vertical={vertical} />;
  return <TaskIcons s={s} vertical={vertical} />;
}

// ------------------------------------------------------------ icons

function TaskIcons({ s, vertical }: { s: Session | null; vertical: boolean }) {
  useEmitter(s);
  const pinned = useShell().pinned;
  const [apps, setApps] = useState<App[]>([]);
  useEffect(() => { loadApps().then(setApps); }, []);
  const groups = appGroups(s, pinned, apps);

  // The windows shown: on hover (passive), or clicked open (takes keys).
  const [open, setOpen] = useState<{ key: string; anchor: Anchor; clicked: boolean } | null>(null);
  const timer = useRef(0);
  const later = (fn: () => void, ms: number) => { clearTimeout(timer.current); timer.current = window.setTimeout(fn, ms); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = open && groups.find((g) => g.key === open.key);
  // Its last window closed: nothing to show.
  useEffect(() => { if (open && !shown?.windows.length) setOpen(null); }, [open, shown?.windows.length]);

  const enter = (g: AppGroup, el: Element, e: React.PointerEvent) => {
    if (e.pointerType === 'touch' || open?.clicked) return;
    if (!g.windows.length) { later(() => setOpen(null), HOVER_CLOSE_MS); return; }
    const anchor = anchorOf(el);
    // Already showing one: switch at once.
    if (open) { clearTimeout(timer.current); setOpen({ key: g.key, anchor, clicked: false }); }
    else later(() => setOpen({ key: g.key, anchor, clicked: false }), HOVER_OPEN_MS);
  };
  const leave = () => { if (!open?.clicked) later(() => setOpen(null), HOVER_CLOSE_MS); };

  return (
    <div className={cls('task-icons', vertical && 'vertical')} onPointerLeave={leave}>
      {groups.map((g) => (
        <TaskIcon key={g.key} s={s} g={g} vertical={vertical} active={!!s && g.windows.some((w) => w.id === s.focusedId && !w.minimized)}
          open={open?.key === g.key}
          onEnter={(el, e) => enter(g, el, e)}
          onShowWindows={(el) => { clearTimeout(timer.current); setOpen(open?.key === g.key && open.clicked ? null : { key: g.key, anchor: anchorOf(el), clicked: true }); }}
          onHide={() => { clearTimeout(timer.current); setOpen(null); }} />
      ))}
      {open && shown && s && (
        <Popover anchor={open.anchor} passive={!open.clicked} className="task-previews" label={`${shown.name}: windows`}
          onClose={() => setOpen(null)}
          onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
          <div className="task-previews-head">{shown.name}</div>
          <div className={cls('task-previews-list', vertical && 'vertical')}>
            {shown.windows.map((w) => <Preview key={w.id} s={s} w={w} onDone={() => setOpen(null)} />)}
          </div>
        </Popover>
      )}
    </div>
  );
}

function TaskIcon({ s, g, vertical, active, open, onEnter, onShowWindows, onHide }: {
  s: Session | null; g: AppGroup; vertical: boolean; active: boolean; open: boolean;
  onEnter: (el: Element, e: React.PointerEvent) => void; onShowWindows: (el: Element) => void; onHide: () => void;
}) {
  const n = g.windows.length;
  const start = () => { if (g.cmd) launch(s, g.cmd, g.name, g.iconName); };
  const click = (e: React.MouseEvent) => {
    onHide();
    if (!s) return;
    if (!n) { start(); return; }
    if (n > 1) { onShowWindows(e.currentTarget); return; }
    const w = g.windows[0];
    if (w.id === s.focusedId && !w.minimized) s.minimize(w, true);
    else s.focus(w.id);
  };
  const menu = (): MenuItem[] => {
    const items: MenuItem[] = [];
    if (g.cmd) items.push({ label: n ? 'New window' : 'Open', icon: PlusIcon, action: start });
    if (g.pinned) items.push({ label: 'Unpin from the bar', icon: PinOffIcon, action: () => unpin(g.pinned!.id) });
    else if (g.cmd) items.push({ label: 'Pin to the bar', icon: PinIcon, action: () => pin({ id: '', name: g.name, cmd: g.cmd!, icon: g.iconName || '' }) });
    if (n === 1 && s) items.push({ separator: true }, ...windowMenu(s, g.windows[0]));
    else if (n > 1 && s) items.push({ separator: true }, { label: `Close ${n} windows`, icon: X, danger: true, action: () => g.windows.forEach((w) => s.close(w)) });
    return items;
  };
  const title = n === 0 ? g.name : n === 1 ? `${g.name}: ${g.windows[0].title}` : `${g.name}: ${n} windows`;
  return (
    <button className={cls('bar-btn', 'task-icon', n > 0 && 'running', active && 'active', open && 'open', vertical && 'vertical')}
      data-popover-anchor aria-label={title} title={open ? undefined : title}
      onPointerEnter={(e) => onEnter(e.currentTarget, e)}
      onClick={click}
      onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onHide(); start(); } }}
      onContextMenu={(e) => { onHide(); const items = menu(); if (items.length) openMenu(e, items); else e.preventDefault(); }}>
      <AppIcon src={g.iconSrc} name={g.iconSrc ? undefined : g.iconName} label={g.name} size={24} />
      {n > 0 && (
        <span className="task-marks" aria-hidden>
          {n <= 3 ? Array.from({ length: n }, (_, i) => <span key={i} className="task-mark" />) : <span className="task-count">{n}</span>}
        </span>
      )}
      {g.pinned && !n && <Elsewhere cmd={g.pinned.cmd} icon={g.pinned.icon} dot />}
    </button>
  );
}

/** One window in the previews: its title, a close button, and a still of
 * it (redrawn while shown). Clicking brings it forward. */
function Preview({ s, w, onDone }: { s: Session; w: Win; onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useLayoutEffect(() => {
    if (w.kind === 'web') return;
    const draw = () => { if (canvas.current) setDrawn(drawThumbnail(w, canvas.current, PREVIEW_W * devicePixelRatio)); };
    draw();
    const t = setInterval(draw, PREVIEW_REFRESH_MS);
    return () => clearInterval(t);
  }, [w]);
  const active = w.id === s.focusedId && !w.minimized;
  return (
    <div className={cls('task-preview', active && 'active', w.minimized && 'minimized')}>
      <button type="button" className="task-preview-main" data-menu-item title={w.title}
        onClick={() => { s.focus(w.id); onDone(); }}
        onContextMenu={(e) => openMenu(e, windowMenu(s, w))}>
        <span className="task-preview-title">{w.title || 'Window'}</span>
        <span className="task-preview-still">
          {w.kind !== 'web' && <canvas ref={canvas} style={{ display: drawn ? undefined : 'none' }} />}
          {(w.kind === 'web' || !drawn) && <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={40} />}
        </span>
      </button>
      <IconButton className="task-preview-close" icon={X} size="sm" label={`Close “${w.title}”`} onClick={() => s.close(w)} />
    </div>
  );
}

// ------------------------------------------------------------ a button per window

function WindowList({ s, labels, vertical }: { s: Session | null; labels: boolean; vertical: boolean }) {
  useEmitter(s);
  if (!s) return <div className="tasks" />;
  const wins = s.appWindows.slice().sort((a, b) => a.id - b.id);
  return (
    <div className={cls('tasks', vertical && 'vertical')}>
      {wins.map((w) => (
        <button key={w.id} title={w.title}
          className={cls('task', w.id === s.focusedId && !w.minimized && 'active', w.minimized && 'minimized', !labels && 'icon')}
          onClick={() => (w.id === s.focusedId && !w.minimized ? s.minimize(w, true) : s.focus(w.id))}
          onAuxClick={(e) => { if (e.button === 1) s.close(w); }}
          onContextMenu={(e) => openMenu(e, windowMenu(s, w))}>
          <AppIcon src={w.icon} name={w.icon ? undefined : w.kind === 'web' ? 'preferences-system' : w.appId} label={w.title} size={16} />
          {labels && <span className="task-title">{w.title}</span>}
        </button>
      ))}
    </div>
  );
}

