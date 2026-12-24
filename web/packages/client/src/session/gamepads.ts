// Game controllers: the browser's (Gamepad API) go to the session in
// front, which makes virtual ones for its apps (src/input/gamepad.rs). Rumble
// comes back.
//
// Browsers only show a page its controllers after a button is pressed
// while the page has focus.

import { toasts } from '../store';
import { manager } from './manager';
import { forwardControllers } from '../kiosk';
import type { Session } from './Session';

/** Per controller (Gamepad API index): what the session has. */
const sent = new Map<number, { session: Session; key: string; seen: number[] }>();
let polling = false;

/** A controller's button or stick has to change by this much to count as the
 * user's doing: sticks at rest tremble. */
const MEANT = 0.2;

const round = (v: number, k: number) => Math.round(v * k) / k;

function state(p: Gamepad) {
  // Standard mapping (most pads in Chromium and Firefox): as is. Otherwise
  // the raw buttons and axes, which fit most pads' first ones.
  return { b: p.buttons.map((b) => round(b.value || (b.pressed ? 1 : 0), 100)), a: p.axes.map((a) => round(a, 1000)) };
}

function poll() {
  const s = manager.active;
  const pads = navigator.getGamepads ? [...navigator.getGamepads()].filter((p): p is Gamepad => !!p && p.connected) : [];
  // Gone, or the session in front changed: take them away from the old one.
  for (const [i, e] of [...sent]) {
    if (!pads.some((p) => p.index === i) || e.session !== s) {
      e.session.send({ t: 'pad_remove', i });
      sent.delete(i);
    }
  }
  if (s && s.status === 'open' && document.visibilityState === 'visible') {
    for (const p of pads) {
      let e = sent.get(p.index);
      if (!e) {
        s.send({ t: 'pad_add', i: p.index, name: p.id });
        e = { session: s, key: '', seen: [] };
        sent.set(p.index, e);
      }
      const st = state(p);
      const key = JSON.stringify(st);
      if (key !== e.key) {
        e.key = key;
        s.send({ t: 'pad', i: p.index, ...st });
        const values = [...st.b, ...st.a], { seen } = e;
        if (values.some((v, n) => Math.abs(v - (seen[n] ?? v)) > MEANT)) {
          e.seen = values;
          // For the shell: the user is here.
          window.dispatchEvent(new CustomEvent('webde-controller'));
        } else if (!seen.length) e.seen = values;
      }
    }
  }
  if (pads.length || sent.size) requestAnimationFrame(poll);
  else polling = false;
}

function start() {
  if (polling) return;
  polling = true;
  requestAnimationFrame(poll);
}

export function installGamepads() {
  if (!('getGamepads' in navigator) || !forwardControllers) return;
  window.addEventListener('gamepadconnected', (e) => {
    const p = (e as GamepadEvent).gamepad;
    toasts.show(`Controller connected: ${p.id.replace(/\s*\(.*\)\s*$/, '')}`, 3000);
    start();
  });
  window.addEventListener('gamepaddisconnected', () => start());
  // A tab coming back (rAF stops while it's hidden).
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') start(); });
  start();
}

/** The game rumbles controller `i`. */
export function rumble(i: number, strong: number, weak: number, ms: number) {
  const p = navigator.getGamepads?.()[i];
  const act = (p as any)?.vibrationActuator;
  if (!act) return;
  if (ms <= 0) { act.reset?.(); return; }
  act.playEffect?.('dual-rumble', { startDelay: 0, duration: Math.min(ms, 5000), strongMagnitude: strong, weakMagnitude: weak })?.catch?.(() => {});
}

/** The session can't make virtual controllers. Said once. */
let warned = false;
export function padError(error: string) {
  if (warned) return;
  warned = true;
  toasts.show(`Controllers don’t work in apps: ${error}`, 10000);
}
