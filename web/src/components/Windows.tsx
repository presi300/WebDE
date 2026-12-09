// Window frames: the web title bar and borders around app windows (and
// shell windows like Settings), plus popups and X11 menus.

import { memo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Session, Win } from '../session/Session';
import { useShell } from '../shell/config';
import { AppIcon, openMenu } from './ui';
import { WebApp } from './WebApps';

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
      <Popups s={s} parent={w.id} />
    </div>
  );
}

export function Override({ s, w }: { s: Session; w: Win }) {
  const size = s.contentSize(w);
  return (
    <div className="content popup override" style={{ left: w.ox, top: w.oy, width: size.w, height: size.h }}>
      <SurfaceHost w={w} />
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

// xdg_toplevel resize edges: top=1 bottom=2 left=4 right=8
const EDGES: [string, number][] = [['t', 1], ['b', 2], ['l', 4], ['r', 8], ['tl', 5], ['tr', 9], ['bl', 6], ['br', 10]];

function windowMenu(s: Session, w: Win) {
  return [
    { label: 'Minimize', icon: '–', action: () => s.minimize(w, true) },
    { label: w.maximized ? 'Restore' : 'Maximize', icon: '□', action: () => s.maximize(w, !w.maximized) },
    { label: w.fullscreen ? 'Leave fullscreen' : 'Fullscreen', icon: '⛶', action: () => s.setFullscreen(w, !w.fullscreen) },
    { separator: true },
    { label: 'Close', icon: '×', danger: true, action: () => s.close(w) },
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
  const fit = s.fitScale(w);
  const cls = ['window', w.kind === 'web' ? 'web' : '', focused ? 'focused' : '', w.ssd ? '' : 'csd',
    w.maximized || w.fullscreen ? 'maximized' : '', w.fullscreen ? 'fullscreen' : '', w.minimized ? 'minimized' : '', blocked ? 'blocked' : '', theme.titleAlign === 'center' ? 'title-center' : '', w.preview ? 'resize-preview' : ''].join(' ');

  const buttons: ReactNode[] = [
    <button key="min" className="wbtn min" title="Minimize" onClick={() => s.minimize(w, true)}>
      <svg viewBox="0 0 10 10"><path d="M2 5h6" /></svg>
    </button>,
    <button key="max" className="wbtn max" title={w.maximized ? 'Restore' : 'Maximize'} onClick={() => s.maximize(w, !w.maximized)}>
      <svg viewBox="0 0 10 10">{w.maximized ? <path d="M3 2.5h4.5V7M2.5 3.5h4v4h-4z" /> : <path d="M2.5 2.5h5v5h-5z" />}</svg>
    </button>,
    <button key="close" className="wbtn close" title="Close" onClick={() => s.close(w)}>
      <svg viewBox="0 0 10 10"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" /></svg>
    </button>,
  ];
  if (theme.buttons === 'left') buttons.reverse();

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
        <div className={`titlebar buttons-${theme.buttons}`}
          onPointerDown={(e) => {
            if ((e.target as Element).closest('button') || e.button !== 0) return;
            s.beginMove(w, e);
          }}
          onDoubleClick={(e) => {
            if ((e.target as Element).closest('button')) return;
            if (theme.titleDoubleClick === 'minimize') s.minimize(w, true);
            else if (theme.titleDoubleClick !== 'none') s.maximize(w, !w.maximized);
          }}
          onContextMenu={(e) => openMenu(e, windowMenu(s, w))}>
          {theme.buttons === 'left' && <div className="wbtns">{buttons}</div>}
          <span className="wicon">{w.kind === 'web' ? <span className="glyph">⚙</span> : <AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={16} />}</span>
          <span className="title">{w.title}</span>
          {theme.buttons === 'right' && <div className="wbtns">{buttons}</div>}
        </div>
      )}
      <div className="content" style={{ width: size.w, height: size.h }}>
        {w.kind === 'web' ? <div className="web-content"><WebApp s={s} w={w} /></div> : <SurfaceHost w={w} />}
        {w.preview && <div className="resize-icon"><AppIcon src={w.icon} name={w.icon ? undefined : w.appId} label={w.title} size={48} /></div>}
        <Popups s={s} parent={w.id} />
      </div>
      {titlebar && !w.maximized && EDGES.map(([cls, edges]) => (
        <div key={cls} className={`resize ${cls}`} onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          s.beginResize(w, edges, e);
        }} />
      ))}
    </div>
  );
});
