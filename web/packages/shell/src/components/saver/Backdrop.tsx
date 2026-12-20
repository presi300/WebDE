// What's behind everything: the animated wallpaper, when one is in use, and
// during the screensaver and the login screen any wallpaper. (Pictures and colours
// are otherwise the desktop's own background, Desktop.tsx.)
//
// One canvas draws the shader for all of them, so the picture just goes on from one
// to the other: on coming back it slows to a stop behind the desktop, which
// can be used already.

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { manager } from '@webde/client';
import { useEmitter } from '@webde/client/react';
import { useShell } from '../../shell/config';
import { shaderOf, speedOf, wallpaperCss } from '../../shell/wallpapers';
import { loginScreen, wallpaperNow } from '../login/state';
import { BigTime } from './BigTime';
import { framesDue, FRAME_RATE, hopeless, KeepsUp, LEVELS, restSize, ShaderClock, startLevel } from './motion';
import { animationPrefs, reducedMotion } from './prefs';
import { fullSize, Painter, paceOf, PICTURE_TIME } from './shaders';
import { sources } from './sources';
import { saver } from './state';
import './saver.css';

export default function Backdrop() {
  const cfg = useShell();
  useEmitter(saver);
  useEmitter(loginScreen);
  useEmitter(manager);
  // Nobody's working yet: a session is still to be chosen (App.tsx).
  const choosing = manager.loaded && !manager.active;
  const wallpaper = wallpaperNow(cfg), id = shaderOf(wallpaper), away = saver.phase !== 'off';
  return createPortal(
    <div className="backdrop" aria-hidden>
      {(away || loginScreen.phase !== 'off') && saver.drawn !== wallpaper && <div className="backdrop-picture" style={{ background: wallpaperCss(wallpaper) }} />}
      {id && <Shader id={id} value={wallpaper} speed={speedOf(cfg.theme.wallpapers, wallpaper)} moving={saver.phase === 'on' || saver.peeking || loginScreen.phase === 'on' || choosing} />}
      {away && cfg.saver.clock && <div className="saver-time"><BigTime /></div>}
    </div>,
    document.body,
  );
}

function Shader({ id, value, speed, moving }: { id: string; value: string; speed: number; moving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<Player | null>(null);
  useEmitter(saver);
  useEmitter(sources);
  useEmitter(animationPrefs);
  useEffect(() => {
    const p = player.current = new Player(canvas.current!);
    return () => p.stop();
  }, []);
  useEffect(() => player.current?.show(id, value), [id, value, sources.key(id), sources.get(id)?.rest, animationPrefs.isUnsafe(id)]);
  useEffect(() => player.current?.pace(paceOf(id) * speed), [id, speed]);
  useEffect(() => { player.current?.move(moving); }, [moving]);
  // (Until this one can be drawn, the last one's picture is still on it.)
  return <canvas ref={canvas} className="backdrop-shader" style={{ visibility: saver.drawn === value ? 'visible' : 'hidden' }} />;
}

/** The moment the picture rested at, for the next time the page loads. */
const REST_KEY = 'webde.animation.rest';
const FIRST_TIME = 24;
/** Back to the start after this long (in the shader's seconds), at a page's
 * load: the numbers get coarse. */
const MAX_TIME = 5000;
/** Frames come at most this often, in ms: 30 a second is smooth enough for
 * slow pictures. (A bit less than 1/30 s, as the screen's frames don't fall
 * exactly on it.) */
const FRAME = 31;
/** To the moment a shader is to stand still at, in ms. */
const FADE = 1500;

class Player {
  private painter: Painter | null = null;
  private id = '';
  private value = '';
  private clock: ShaderClock;
  private level = 0;
  private wanted = false;
  private frame = 0;
  private at = 0;
  private drawnAt = 0;
  /** The time of the last frame of one that goes on from frame to frame. */
  private reached = 0;
  private keepsUp = new KeepsUp();

  constructor(private canvas: HTMLCanvasElement) {
    this.clock = new ShaderClock(this.rested());
    this.open();
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.open);
    window.addEventListener('resize', this.resized);
  }

  /** Where it stood still last. */
  private rested() {
    const rest = Number(localStorage.getItem(REST_KEY));
    return rest > 0 && rest < MAX_TIME ? rest : FIRST_TIME;
  }

  private open = () => {
    // Without WebGL the wallpaper's plain picture stays.
    try { this.painter = new Painter(this.canvas); } catch { this.painter = null; }
    if (this.id) this.still();
  };
  private lost = (e: Event) => {
    e.preventDefault(); // (so that it comes back)
    this.painter = null;
    saver.setDrawn(null);
    if (this.frame) animationPrefs.stopped(this.id);
  };
  private resized = () => { if (!this.frame) this.draw(true); };

  pace(pace: number) { this.clock.pace = pace; }

  show(id: string, value: string) {
    [this.id, this.value] = [id, value];
    const go = () => {
      if (this.id !== id) return;
      if (this.frame) this.draw(false);
      else {
        // (One that grows would take as long to get where it was as it took then.)
        this.clock.time = sources.get(id)?.rest ?? (sources.grows(id) ? PICTURE_TIME : this.rested());
        this.still();
      }
      if (this.wanted) this.move(true);
    };
    // One of the user's own is fetched and tried first (or not drawn at all).
    if (animationPrefs.usable(id)) go();
    else animationPrefs.ready(id).then(go, (e) => console.warn(`wallpaper ${id}:`, e));
  }

  /** Draw it standing still. `done`: once it's there. */
  private still(done?: () => void) {
    const { id } = this, show = () => {
      if (this.id === id && !this.frame) this.draw(true);
      done?.();
    };
    if (!sources.grows(id) || !this.painter || !animationPrefs.usable(id)) { show(); return; }
    this.painter.runUp(id, this.clock.time, ...this.size(restSize(animationPrefs.speed(id) ?? 0)), () => this.id === id && !this.frame).then(show, (e) => { console.warn(e); done?.(); });
  }

  private size(k: number): [number, number] {
    const [w, h] = fullSize(this.id);
    return [Math.ceil(w * k), Math.ceil(h * k)];
  }

  /** Get going, if it's to move on this device, or come to rest. */
  async move(on: boolean) {
    this.wanted = on;
    if (!on) return; // (the running frames slow down)
    const { id } = this, { animate } = animationPrefs;
    if (animate === 'off' || reducedMotion() || !this.painter || !animationPrefs.usable(id)) return;
    let ms = animationPrefs.speed(id);
    if (ms === undefined) {
      try { ms = await animationPrefs.measure(id); } catch { return; }
      if (!this.wanted || this.id !== id) return;
    }
    const level = startLevel(ms);
    if ((level === null && animate === 'auto') || hopeless(ms)) { this.wanted = false; return; }
    this.level = level ?? LEVELS.length - 1;
    this.keepsUp = new KeepsUp();
    if (this.frame) return;
    this.at = performance.now();
    this.reached = this.clock.time;
    this.frame = requestAnimationFrame(this.tick);
  }

  private tick = (now: number) => {
    this.frame = 0;
    const dt = now - this.at;
    this.at = now;
    if (this.wanted && this.keepsUp.frame(dt)) {
      if (this.level < LEVELS.length - 1) this.level++;
      else if (animationPrefs.animate === 'auto') this.wanted = false;
    }
    if (this.clock.step(dt / 1000, this.wanted) && this.painter) {
      if (sources.grows(this.id)) this.goOn();
      else if (now - this.drawnAt >= FRAME) { this.drawnAt = now; this.draw(false); }
      this.frame = requestAnimationFrame(this.tick);
      return;
    }
    const rest = sources.get(this.id)?.rest;
    if (rest === undefined) {
      this.draw(true);
      localStorage.setItem(REST_KEY, String(this.clock.time));
    } else {
      const fade = this.freeze();
      this.clock.time = rest;
      this.still(fade);
    }
  };

  /** The next frames of one that goes on from its last: by its own time, so
   * that those that count frames get slower and faster, too. */
  private goOn() {
    const n = framesDue(this.clock.time - this.reached);
    if (!n) return;
    for (let i = 1; i <= n; i++) this.draw(false, this.reached + i / FRAME_RATE);
    // (What it can't catch up with is left out.)
    this.reached = Math.max(this.reached + n / FRAME_RATE, this.clock.time - 1 / FRAME_RATE);
  }

  /** Keep what's drawn now over what's drawn next, until it's told to fade. */
  private freeze(): () => void {
    const { canvas } = this, last = document.createElement('canvas');
    [last.width, last.height, last.className] = [canvas.width, canvas.height, 'backdrop-last'];
    last.getContext('2d')?.drawImage(canvas, 0, 0);
    canvas.after(last);
    return () => { last.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE, easing: 'ease-in-out' }).finished.then(() => last.remove(), () => last.remove()); };
  }

  /** `rest`: it stays like this, so it's worth all its pixels. */
  private draw(rest: boolean, time = this.clock.time) {
    if (!this.painter || !this.id || !animationPrefs.usable(this.id)) return;
    const k = rest ? restSize(animationPrefs.speed(this.id) ?? 0) : LEVELS[this.level];
    try {
      this.painter.draw(this.id, time, ...this.size(k));
    } catch (e) {
      console.warn(e);
      this.painter = null;
      saver.setDrawn(null);
      return;
    }
    saver.setDrawn(this.value);
  }

  stop() {
    this.wanted = false;
    this.painter = null;
    cancelAnimationFrame(this.frame);
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.open);
    window.removeEventListener('resize', this.resized);
    saver.setDrawn(null);
  }
}
