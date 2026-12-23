// A minimal WebDE shell, built only on the client library (no framework):
// app windows with a title bar (move, resize, close), their menus, and a
// bar with the window list and a terminal button. See docs/SHELLS.md.

import {
  api, installErrorReporting, installGlobalInput, LoginNeeded, manager, PasswordError, setWindowPolicy,
  type Session, type Win,
} from '@webde/client';
import '@webde/client/base.css';
import './style.css';

const app = document.getElementById('app')!;

// This shell's settings, under its own id: built in here, then the system's
// defaults (`[shells.minimal]` in the defaults file), then your changes
// (shell-minimal.json, saved with api.saveShell(changes, ID)).
const ID = 'minimal';
const settings = { terminal: 'foot' };

// The window manager is the library's; a shell changes its defaults with
// hooks. Here new windows open at the top left of the free area (by default
// they cascade).
setWindowPolicy({ place: (_w, desk) => ({ x: desk.workArea.x + 16, y: desk.workArea.y + 16 }) });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** Not logged in, no password yet, or locked. */
function passwordScreen(state: string) {
  const form = el('form', 'login');
  const input = el('input');
  input.type = 'password';
  input.placeholder = state === 'setup' ? 'Choose a WebDE password' : 'WebDE password';
  const msg = el('div');
  form.append(el('b', '', state === 'setup' ? 'Set a password' : 'Locked'), input, el('button', '', 'OK'), msg);
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await (state === 'setup' ? api.setPassword(input.value) : api.unlock(input.value));
      location.reload();
    } catch (err) {
      msg.textContent = err instanceof PasswordError ? err.message : String(err);
    }
  };
  app.replaceChildren(form);
  input.focus();
}

/** Put these elements in `parent`, if they aren't there already: taking one
 * out and putting it back while the mouse is pressed on it loses the click. */
function show(parent: HTMLElement, kids: Node[]) {
  if (kids.length !== parent.childNodes.length || kids.some((kid, i) => kid !== parent.childNodes[i])) parent.replaceChildren(...kids);
}

/** The frames of one session's windows, kept between changes (so a drag
 * keeps its element). */
const frames = new Map<number, { root: HTMLElement; title: HTMLElement; box: HTMLElement }>();

function frame(s: Session, w: Win) {
  let f = frames.get(w.id);
  if (!f) {
    const root = el('div', 'win');
    const title = el('div', 'title');
    const close = el('button', '', '×');
    close.onclick = () => s.close(w);
    title.append(el('span'), close);
    // A drag on the title bar moves the window (the library does it).
    title.onpointerdown = (e) => { if (e.target === close || e.button !== 0) return; s.beginMove(w, e); };
    const box = el('div', 'box');
    const grip = el('div', 'grip');
    grip.onpointerdown = (e) => { e.stopPropagation(); s.beginResize(w, 10, e); }; // bottom + right
    root.append(title, box, grip);
    root.addEventListener('pointerdown', () => s.focus(w.id), true);
    f = { root, title, box };
    frames.set(w.id, f);
  }
  const size = s.contentSize(w);
  f.root.className = `win${w.id === s.focusedId ? ' focused' : ''}${w.minimized ? ' minimized' : ''}`;
  Object.assign(f.root.style, { left: `${w.x}px`, top: `${w.y}px`, zIndex: String(w.z) });
  f.title.style.display = s.hasTitlebar(w) ? '' : 'none';
  f.title.firstChild!.textContent = w.title;
  Object.assign(f.box.style, { width: `${size.w}px`, height: `${size.h}px` });
  // The library's surface (canvas + input area), and the window's menus.
  const kids: Node[] = w.surface ? [w.surface.clip] : [];
  for (const p of s.popupsOf(w.id)) kids.push(popup(s, p, p.px, p.py));
  show(f.box, kids);
  return f.root;
}

/** A menu or tooltip: placed where the library says, in its parent's box
 * (popups) or on the desktop (X11 menus). */
function popup(s: Session, w: Win, x = 0, y = 0): HTMLElement {
  const size = s.contentSize(w);
  const box = el('div', 'popup');
  if (w.carried) box.style.pointerEvents = 'none';
  Object.assign(box.style, { left: `${x}px`, top: `${y}px`, width: `${size.w}px`, height: `${size.h}px`, zIndex: '50000' });
  if (w.surface) box.append(w.surface.clip);
  for (const p of s.popupsOf(w.id)) box.append(popup(s, p, p.px, p.py));
  return box;
}

/** A tab shows no session until one is chosen: the running ones, and a
 * new one. */
function picker() {
  const box = el('div', 'picker', 'Choose a session:');
  for (const info of manager.list) {
    const b = el('button', '', info.name);
    b.onclick = () => manager.attach(info.id);
    box.append(b);
  }
  const add = el('button', '', 'New session');
  add.onclick = () => manager.create();
  box.append(add);
  return box;
}

function desktop() {
  const desk = el('div', 'desk');
  const bar = el('div', 'bar');
  app.replaceChildren(desk, bar);
  let shown: Session | null = null;
  let unsubscribe = () => {};

  const render = () => {
    const s = manager.active;
    if (s !== shown) {
      shown?.setDesktop(null);
      unsubscribe();
      // The session measures this element: it's the screen apps see.
      s?.setDesktop(desk);
      shown = s;
      unsubscribe = s ? s.subscribe(render) : () => {};
      frames.clear();
    }
    const wins = s ? [...s.wins.values()] : [];
    const tops = wins.filter((w) => w.kind === 'toplevel');
    for (const id of frames.keys()) if (!s?.wins.has(id)) frames.delete(id);
    show(desk, s ? [
      ...tops.map((w) => frame(s, w)),
      ...wins.filter((w) => w.kind === 'override' || w.kind === 'layer').map((w) => popup(s, w, w.ox, w.oy)),
    ] : [picker()]);

    const term = el('button', '', 'Terminal');
    term.onclick = () => s?.spawn(settings.terminal);
    const list = tops.filter((w) => !(w.parent && s!.wins.has(w.parent))).map((w) => {
      const b = el('button', w.id === s!.focusedId && !w.minimized ? 'focused' : '', w.title || w.appId || 'window');
      // Focusing brings a minimized window back; a click on the focused
      // one minimizes it.
      b.onclick = () => (w.id === s!.focusedId && !w.minimized ? s!.minimize(w, true) : s!.focus(w.id));
      return b;
    });
    const status = el('span', 'status', s ? `${s.name}: ${s.status}` : 'no session');
    bar.replaceChildren(term, ...list, status);
  };
  manager.subscribe(render);
  render();
}

async function start() {
  installErrorReporting();
  try {
    const me = await api.me();
    if (me.state !== 'ok') return passwordScreen(me.state);
  } catch (e) {
    if (e instanceof LoginNeeded) {
      app.textContent = 'Log in with a link: run `webde --login-link` on the server.';
      return;
    }
    throw e;
  }
  const { defaults, user } = await api.shell(ID);
  Object.assign(settings, defaults, user);
  installGlobalInput();
  // This tab's sessions if it's reloaded; else none, and the picker.
  await manager.init();
  desktop();
}

start();
