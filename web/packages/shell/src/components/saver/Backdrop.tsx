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
import { shaderOf, wallpaperCss } from '../../shell/wallpapers';
import { loginScreen, wallpaperNow } from '../login/state';
import { BigTime } from './BigTime';
import { KeepsUp, LEVELS, ShaderClock, startLevel } from './motion';
import { animationPrefs, reducedMotion } from './prefs';
import { fullSize, Painter } from './shaders';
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
      {id && <Shader id={id} value={wallpaper} moving={saver.phase === 'on' || loginScreen.phase === 'on' || choosing} />}
      {away && cfg.saver.clock && <div className="saver-time"><BigTime /></div>}
    </div>,
    document.body,
  );
}

function Shader({ id, value, moving }: { id: string; value: string; moving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<Player | null>(null);
  useEffect(() => {
    const p = player.current = new Player(canvas.current!);
    return () => p.stop();
  }, []);
  useEffect(() => player.current?.show(id, value), [id, value]);
  useEffect(() => { player.current?.move(moving); }, [moving]);
  return <canvas ref={canvas} className="backdrop-shader" />;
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
/** Slower than this, the resting picture isn't drawn once more at full size:
 * it would hold up coming back, in ms. */
const SHARP = 60;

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
  private keepsUp = new KeepsUp();

  constructor(private canvas: HTMLCanvasElement) {
    const rest = Number(localStorage.getItem(REST_KEY));
    this.clock = new ShaderClock(rest > 0 && rest < MAX_TIME ? rest : FIRST_TIME);
    this.open();
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.open);
    window.addEventListener('resize', this.resized);
  }

  private open = () => {
    // Without WebGL the wallpaper's plain picture stays.
    try { this.painter = new Painter(this.canvas); } catch { this.painter = null; }
    if (this.id) this.draw(true);
  };
  private lost = (e: Event) => {
    e.preventDefault(); // (so that it comes back)
    this.painter = null;
    saver.setDrawn(null);
  };
  private resized = () => { if (!this.frame) this.draw(true); };

  show(id: string, value: string) {
    [this.id, this.value] = [id, value];
    this.draw(!this.frame);
    if (this.wanted) this.move(true);
  }

  /** Get going, if it's to move on this device, or come to rest. */
  async move(on: boolean) {
    this.wanted = on;
    if (!on) return; // (the running frames slow down)
    const { id } = this, { animate } = animationPrefs;
    if (animate === 'off' || reducedMotion() || !this.painter) return;
    let ms = animationPrefs.speed(id);
    if (ms === undefined) {
      try { ms = await animationPrefs.measure(id); } catch { return; }
      if (!this.wanted || this.id !== id) return;
    }
    const level = startLevel(ms);
    if (level === null && animate === 'auto') { this.wanted = false; return; }
    this.level = level ?? LEVELS.length - 1;
    this.keepsUp = new KeepsUp();
    if (this.frame) return;
    this.at = performance.now();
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
      if (now - this.drawnAt >= FRAME) { this.drawnAt = now; this.draw(false); }
      this.frame = requestAnimationFrame(this.tick);
      return;
    }
    this.draw(true);
    localStorage.setItem(REST_KEY, String(this.clock.time));
  };

  /** `rest`: it stays like this, so it's worth all its pixels. */
  private draw(rest: boolean) {
    if (!this.painter || !this.id) return;
    const sharp = rest && (animationPrefs.speed(this.id) ?? 0) < SHARP;
    const k = sharp ? 1 : LEVELS[this.level], [w, h] = fullSize();
    try {
      this.painter.draw(this.id, this.clock.time, Math.ceil(w * k), Math.ceil(h * k));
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
