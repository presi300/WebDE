// A small picture of an animated wallpaper, for Settings. With `lively` it
// moves while its card is pointed at, if it may on this device.

import { useEffect, useRef, useState } from 'react';
import { useEmitter } from '@webde/client/react';
import { wallpaperCss } from '../../shell/wallpapers';
import { weight } from './motion';
import { animationPrefs, reducedMotion } from './prefs';
import { drawPicture, drawStill, paceOf, PICTURE_TIME } from './shaders';
import { sources } from './sources';

const WIDTH = 320, HEIGHT = 180;

/** Pictures drawn before, by shader and moment: a page of them opens again
 * without drawing any. The oldest go first. */
const kept = new Map<string, HTMLCanvasElement>();
/** How many are kept (0.2 MB each). */
const KEPT = 40;

function keep(name: string, canvas: HTMLCanvasElement) {
  const copy = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT });
  copy.getContext('2d')?.drawImage(canvas, 0, 0);
  kept.delete(name);
  kept.set(name, copy);
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

/** Drawing may hold up a frame of the page this long (ms). Without a graphics
 * card one picture can take longer than that, and a page shows a dozen: the
 * others wait for the next frames, so that the page itself is there first. */
const PER_FRAME = 8;
let spent = 0, frame = 0;
const waiting = new Set<() => void>();

function nextFrame() {
  frame = 0;
  spent = 0;
  for (const draw of waiting) {
    if (spent >= PER_FRAME) break;
    waiting.delete(draw);
    timed(draw);
  }
}
function timed(draw: () => void) {
  const start = performance.now();
  draw();
  spent += performance.now() - start;
  frame ||= requestAnimationFrame(nextFrame);
}
/** Draw now if there's time in this frame, or in one to come. Returns how to
 * call it off. */
function inTurn(draw: () => void) {
  if (spent < PER_FRAME && !waiting.size) timed(draw);
  else waiting.add(draw);
  return () => { waiting.delete(draw); };
}

export function ShaderPicture({ id, value, className, lively, speed = 1 }: { id: string; value: string; className?: string; lively?: boolean; speed?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(true);
  useEmitter(sources);
  useEmitter(animationPrefs);
  const unsafe = animationPrefs.isUnsafe(id);
  const key = sources.key(id), rest = sources.get(id)?.rest ?? PICTURE_TIME;
  useEffect(() => {
    const canvas = ref.current!, name = `${key} ${rest}`;
    const before = animationPrefs.usable(id) && kept.get(name);
    if (before) {
      canvas.getContext('2d')?.drawImage(before, 0, 0);
      setDrawn(true);
      return;
    }
    const done = (ok: boolean) => { setDrawn(ok); if (ok) keep(name, canvas); };
    setDrawn(false);
    if (animationPrefs.usable(id) && !sources.grows(id)) return inTurn(() => done(drawPicture(canvas, id, rest)));
    let here = true;
    animationPrefs.ready(id).then(() => (here ? drawStill(canvas, id, sources.get(id)?.rest) : false)).then((ok) => { if (here) done(ok); }, () => {});
    return () => { here = false; };
  }, [id, key, rest, unsafe]);
  useEffect(() => {
    const canvas = ref.current, card = lively && canvas?.closest('.k-card');
    if (!canvas || !card) return;
    let frame = 0, time = rest, at = 0;
    const tick = (now: number) => {
      time += Math.min(0.1, (now - at) / 1000) * paceOf(id) * speed;
      at = now;
      drawPicture(canvas, id, time);
      frame = requestAnimationFrame(tick);
    };
    const enter = () => {
      const ms = animationPrefs.speed(id);
      if (frame || !animationPrefs.usable(id) || reducedMotion() || animationPrefs.animate === 'off' || (ms !== undefined && weight(ms) === 'heavy')) return;
      at = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const leave = () => { cancelAnimationFrame(frame); frame = 0; };
    card.addEventListener('pointerenter', enter);
    card.addEventListener('pointerleave', leave);
    return () => { leave(); card.removeEventListener('pointerenter', enter); card.removeEventListener('pointerleave', leave); };
  }, [id, lively, rest, speed]);
  // (Its plain stand-in shows where the browser can't draw it.)
  return <canvas ref={ref} width={WIDTH} height={HEIGHT} className={className} style={drawn ? undefined : { background: wallpaperCss(value) }} />;
}
