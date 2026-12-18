// The window switcher (Alt+Tab, Alt+`): the session's windows, most recent
// first, as cards over the desktop. It opens on the window before the one in
// front; Tab moves on, letting go of the keys' modifiers switches, Esc stays.
// A quick press and release switches straight away, without showing it.

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { manager, keyNames, shortcuts, type App, type Mod, type Session, type ShortcutContext, type Win } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { Kbd, WindowCard } from '../../kit';
import { appName, loadApps } from '../bar/apps';
import { WindowIcon, WindowStill } from './thumb';

/** Let go sooner than this: switch without showing the cards. */
const QUICK_MS = 120;
/** Cards: as wide as this, narrower (down to MIN) to fit, in at most ROWS
 * rows; past that the cards scroll. */
const CARD_W = 216;
const MIN_W = 140;
const ROWS = 4;
const GAP = 8;
const PAD = 16;

interface State {
  s: Session;
  /** The windows, most recent first, as when it opened. */
  ids: number[];
  sel: number;
  shown: boolean;
  held: Mod[];
}

let state: State | null = null;
let timer = 0;
let ungrab: (() => void) | null = null;
const listeners = new Set<() => void>();
const set = (v: State | null) => { state = v; for (const f of listeners) f(); };
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };

/** Its windows still open, in order. */
const live = (st: State) => st.ids.map((id) => st.s.wins.get(id)).filter((w): w is Win => !!w);

/** The `switch` action: open the switcher, or move along when it's open. */
export function switchWindows(ctx: ShortcutContext) {
  const s = manager.active;
  if (!s) return;
  if (s.mobile || manager.info(s.id)?.mobile) { s.setOverlay(s.overlay === 'switcher' ? null : 'switcher'); return; }
  if (state) { move(ctx.reverse ? -1 : 1); return; }
  const wins = s.deskWindows;
  const front = wins[0] && wins[0].id === s.focusedId && !wins[0].minimized;
  let sel = wins.length > 1 && front ? wins[1].id : wins[0]?.id ?? -1;
  if (ctx.reverse && wins.length) sel = wins[wins.length - 1].id;
  const held = ctx.held;
  ungrab = shortcuts.grab(onKey);
  set({ s, ids: wins.map((w) => w.id), sel, shown: !held.length, held });
  if (held.length) timer = window.setTimeout(() => { if (state) set({ ...state, shown: true }); }, QUICK_MS);
}

function move(by: number) {
  if (!state) return;
  const list = live(state);
  if (!list.length) return;
  const i = list.findIndex((w) => w.id === state!.sel);
  const next = list[((i < 0 ? 0 : i + by) % list.length + list.length) % list.length];
  set({ ...state, sel: next.id, shown: true });
}

function finish(): State | null {
  const st = state;
  clearTimeout(timer);
  ungrab?.();
  ungrab = null;
  set(null);
  return st;
}

/** Switch to the window picked (or `id`). */
function commit(id?: number) {
  const st = finish();
  const w = st && st.s.wins.get(id ?? st.sel);
  if (st && w) st.s.focus(w.id);
}

const DOWN: Record<Mod, (e: KeyboardEvent) => boolean> = {
  Alt: (e) => e.altKey, Ctrl: (e) => e.ctrlKey, Shift: (e) => e.shiftKey, Super: (e) => e.metaKey,
};

function onKey(e: KeyboardEvent) {
  if (!state) return;
  // Its modifiers let go (or found up: the release went elsewhere).
  if (state.held.length && !state.held.every((m) => DOWN[m](e))) { commit(); return; }
  if (e.type !== 'keydown') return;
  const hit = shortcuts.match(e);
  if (hit?.action === 'switch') { move(hit.reverse ? -1 : 1); return; }
  switch (e.code) {
    case 'Tab': move(e.shiftKey ? -1 : 1); break;
    case 'ArrowRight': move(1); break;
    case 'ArrowLeft': move(-1); break;
    case 'Escape': finish(); break;
    case 'Enter': case 'NumpadEnter': case 'Space': commit(); break;
    case 'KeyQ': {
      const w = state.s.wins.get(state.sel);
      if (w) state.s.close(w);
      break;
    }
  }
}

// Another window (or the browser) takes the keyboard: stay where we are.
window.addEventListener('blur', () => { if (state) finish(); });

/** How wide the cards are to fit `n` across `room` pixels in ROWS rows. */
function cardWidth(n: number, room: number): number {
  const per = (w: number) => Math.max(1, Math.floor((room + GAP) / (w + PAD + GAP)));
  for (let w = CARD_W; w > MIN_W; w -= 4) if (Math.ceil(n / per(w)) <= ROWS) return w;
  return MIN_W;
}

/** The switcher, while open (mounted once with the shell's overlays). */
export function WindowSwitcher() {
  const st = useSyncExternalStore(subscribe, () => state);
  return st?.shown ? <Panel st={st} /> : null;
}

function Panel({ st }: { st: State }) {
  useEmitter(st.s);
  const [apps, setApps] = useState<App[]>([]);
  useEffect(() => { loadApps().then(setApps); }, []);
  const list = live(st);
  // A picked window that closed: its neighbour.
  let cur = list.find((w) => w.id === st.sel);
  if (!cur && list.length) {
    const was = st.ids.indexOf(st.sel);
    cur = list[Math.min(list.length - 1, st.ids.slice(0, was).filter((id) => st.s.wins.has(id)).length)];
  }
  useEffect(() => { if (cur && cur.id !== st.sel && state) set({ ...state, sel: cur.id }); }, [cur, st.sel]);
  const width = useMemo(() => cardWidth(list.length, Math.min(window.innerWidth * 0.9, 1400) - 2 * PAD), [list.length]);
  const let_go = st.held.length ? `Let go of ${st.held.map((m) => keyNames(m)[0]).join('+')} to switch` : 'Enter to switch';
  if (!list.length) {
    return (
      <div className="switcher-layer" onPointerDown={() => finish()}>
        <div className="switcher switcher-empty k-panel" role="status">No windows are open</div>
      </div>
    );
  }
  const rowH = width * 10 / 16 + 20 + 6 + PAD + GAP;
  return (
    <div className="switcher-layer" onPointerDown={(e) => { if (e.target === e.currentTarget) finish(); }}>
      <div className="switcher k-panel">
        <div className="switcher-cards" role="listbox" aria-label="Windows" style={{ '--wcard-w': `${width + PAD}px`, maxHeight: rowH * ROWS } as React.CSSProperties}>
          {list.map((w) => (
            <WindowCard key={w.id} option title={w.title} active={w === cur} minimized={w.minimized} ownTab={w.inOwnTab}
              icon={<WindowIcon w={w} size={16} />} still={<WindowStill w={w} width={width} refresh={500} />}
              onOpen={() => commit(w.id)} />
          ))}
        </div>
        {cur && (
          <div className="switcher-foot">
            <div className="switcher-sel">
              <span className="switcher-title">{cur.title || 'Window'}</span>
              <span className="switcher-app">{appName(cur, apps)}{cur.inOwnTab ? ' · in its own tab: switching goes there' : cur.minimized && ' · minimized: switching to it brings it back'}</span>
            </div>
            <div className="switcher-hints">
              <span><Kbd keys="Tab" />next</span>
              <span><Kbd keys={['Shift', 'Tab']} />back</span>
              <span><Kbd keys="Q" />close it</span>
              <span>{let_go} · Esc to stay</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
