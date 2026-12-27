// The capture screen: choose an area, a window or the whole screen, over
// the dimmed desktop. It goes away while the picture is taken (and during
// the delay, so menus can be opened), then the editor opens with it. Loaded
// the first time it opens.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, Camera, Monitor, Scan } from 'lucide-react';
import { returnFocusToApp, type Session, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { AreaSelect, Button, cls, Panel, Select, Tabs, type Area } from '@webde/kit';
import { canShareTab, grabArea, grabScreen, grabShared, grabWindow, shareTab, windowBox } from './grab';
import { failed, screenshot, type Shot } from './state';
import './screenshot.css';

type Mode = 'area' | 'window' | 'screen';
const MODES = [
  { value: 'area', label: 'Area', icon: Scan },
  { value: 'window', label: 'Window', icon: AppWindow },
  { value: 'screen', label: 'Whole screen', icon: Monitor },
] as const;
const DELAYS = [['0', 'No delay'], ['3', '3 seconds'], ['5', '5 seconds'], ['10', '10 seconds']] as const;
type Delay = (typeof DELAYS)[number][0];

/** Smaller than this (px) is a slip, not an area. */
const MIN_AREA = 8;

/** What was chosen last, until the page is reloaded: the next screenshot is
 * often the same kind. */
let last: { mode: Mode; delay: Delay } = { mode: 'area', delay: '0' };

export default function Capture({ s }: { s: Session }) {
  useEmitter(s);
  const real = screenshot.realScreen;
  const [mode, setMode] = useState<Mode>(last.mode);
  const [delay, setDelay] = useState<Delay>(last.delay);
  const [area, setArea] = useState<Area | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  /** Seconds left; 0: the picture is being taken. Null: still choosing. */
  const [left, setLeft] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const cancelled = useRef(false);
  const [, remeasure] = useState(0);
  useEffect(() => {
    const on = () => remeasure((n) => n + 1);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);

  // What an area can be of: the real screen, or the desktop between the
  // bars (which a page can't photograph).
  const desk = s.desktopElement?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
  const stage = real ? { x: 0, y: 0, w: innerWidth, h: innerHeight } : { x: desk.left, y: desk.top, w: desk.width, h: desk.height };
  const wins = s.deskWindows.filter((w) => !w.minimized && windowBox(s, w));
  const win = wins.find((w) => w.id === picked) ?? wins[0];

  const ready = mode === 'area' ? !!area && area.w >= MIN_AREA && area.h >= MIN_AREA : mode === 'window' ? !!win : real || canShareTab();

  const choosing = left === null;
  // The keyboard is the capture screen's while choosing. (Not during the
  // delay: then it's back with the app.)
  useLayoutEffect(() => {
    if (!choosing) return;
    const el = ref.current!;
    el.focus({ preventScroll: true });
    const back = (e: FocusEvent) => {
      const t = e.target as Element | null;
      if (t && !el.contains(t) && !t.closest('[data-overlay]')) el.focus({ preventScroll: true });
    };
    document.addEventListener('focusin', back);
    return () => { document.removeEventListener('focusin', back); setTimeout(() => returnFocusToApp(el), 0); };
  }, [choosing]);
  useEffect(() => () => { cancelled.current = true; }, []);
  useEffect(() => { cancelled.current = false; }, []);

  const capture = async (target: Win | undefined = win) => {
    if (!choosing || !(ready || target)) return;
    last = { mode, delay };
    try {
      // First: the browser wants a click or key press for it.
      const stream = mode === 'screen' && !real ? await shareTab() : null;
      if (mode === 'screen' && !real && !stream) return; // they said no: choose again
      for (let n = Number(delay); n > 0; n--) {
        setLeft(n);
        await new Promise((r) => setTimeout(r, 1000));
        if (cancelled.current) { stream?.getTracks().forEach((t) => t.stop()); return; }
      }
      setLeft(0);
      const part = area && { ...area, x: area.x + stage.x, y: area.y + stage.y };
      let shot: Shot;
      if (mode === 'window') shot = grabWindow(s, target!);
      else if (mode === 'area') shot = real ? await grabScreen(part) : await grabArea(s, part!);
      else shot = real ? await grabScreen(null) : await grabShared(stream!);
      if (!cancelled.current) screenshot.edit(s, shot);
    } catch (e) { failed(e); }
    screenshot.set(false);
  };
  const cancel = () => { cancelled.current = true; screenshot.set(false); };

  // (Where the focus is doesn't matter, but a control keeps its own keys.)
  const key = (e: React.KeyboardEvent) => {
    const on = (e.target as Element).closest('button, select');
    if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    else if (e.key === 'Enter' && !on) { e.preventDefault(); if (ready) capture(); }
    else if (mode === 'window' && !on && /^Arrow/.test(e.key) && wins.length) {
      e.preventDefault();
      const by = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      setPicked(wins[(wins.indexOf(win!) + by + wins.length) % wins.length].id);
    } else if (e.key === 'Tab') {
      const all = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), select, [tabindex="0"]:not(button)')];
      const at = all.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey ? at <= 0 : at === all.length - 1) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]?.focus(); }
    }
    e.stopPropagation();
  };

  if (left === 0) return null;
  if (left !== null) {
    return (
      <div className="shot-wait k-panel" role="status">
        <span>Screenshot in {left} {left === 1 ? 'second' : 'seconds'}</span>
        <Button size="sm" onClick={cancel}>Cancel</Button>
      </div>
    );
  }

  const hint = mode === 'area' ? `Drag to select an area. Press Enter to capture it, or Esc to cancel.${real ? '' : ' Bars and menus aren’t included.'}`
    : mode === 'window' ? (win ? 'Click a window to capture it. Use the arrow keys to reach windows behind it.' : 'There are no windows on this desktop.')
    : real ? 'Captures everything on this screen, including bars and menus.'
    : canShareTab() ? 'Captures everything in this tab, including bars and menus. Your browser asks for permission to share the tab first.'
    : 'This browser can’t share its tab. Capture an area or a window instead.';
  return (
    <div ref={ref} className="shot" role="dialog" aria-modal aria-label="Take a screenshot" data-overlay tabIndex={-1} onKeyDown={key}>
      {mode === 'area' && (
        <div className="shot-stage" style={{ left: stage.x, top: stage.y, width: stage.w, height: stage.h }}>
          <AreaSelect value={area} onChange={setArea} label="Area to capture" onDrag={setDragging}
            describe={(a) => `${Math.round(a.w * devicePixelRatio)} × ${Math.round(a.h * devicePixelRatio)}`} />
        </div>
      )}
      {mode === 'window' && (
        <div className="shot-windows" onPointerMove={(e) => {
          const over = wins.find((w) => { const b = windowBox(s, w)!; return e.clientX >= b.left && e.clientX < b.right && e.clientY >= b.top && e.clientY < b.bottom; });
          if (over) setPicked(over.id);
        }} onClick={(e) => {
          const over = wins.find((w) => { const b = windowBox(s, w)!; return e.clientX >= b.left && e.clientX < b.right && e.clientY >= b.top && e.clientY < b.bottom; });
          if (over) { setPicked(over.id); capture(over); }
        }}>
          {win && <WindowOutline key={win.id} s={s} w={win} />}
        </div>
      )}
      {mode === 'screen' && <div className="shot-screen" />}
      <Panel className={cls('shot-panel', dragging && 'away')} style={{ bottom: innerHeight - desk.bottom }}>
        <div className="shot-controls">
          <Tabs label="What to capture" value={mode} options={MODES} onChange={setMode} />
          <Select label="Delay" value={delay} options={DELAYS} onChange={setDelay} />
          <span className="spacer" />
          <Button variant="plain" onClick={cancel}>Cancel</Button>
          <Button variant="primary" icon={Camera} disabled={!ready} onClick={() => capture()}>Capture</Button>
        </div>
        <p className="shot-hint" role="status">{hint}</p>
      </Panel>
    </div>
  );
}

/** The window picked, as its picture will be: whole, also when another one
 * covers it. */
function WindowOutline({ s, w }: { s: Session; w: Win }) {
  const host = useRef<HTMLDivElement>(null);
  const box = windowBox(s, w);
  const image = useMemo(() => { try { return grabWindow(s, w).image; } catch { return null; } }, [s, w]);
  useLayoutEffect(() => {
    if (!image) return;
    host.current!.prepend(image);
    return () => image.remove();
  }, [image]);
  if (!box) return null;
  return (
    <div ref={host} className="shot-window" style={{ left: box.left, top: box.top, width: box.width, height: box.height }}>
      <span className={cls('k-area-size', box.top < 32 && 'k-inside')}>{w.title || 'Window'}</span>
    </div>
  );
}
