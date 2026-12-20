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

export function ShaderPicture({ id, value, className, lively, speed = 1 }: { id: string; value: string; className?: string; lively?: boolean; speed?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(true);
  useEmitter(sources);
  useEmitter(animationPrefs);
  const unsafe = animationPrefs.isUnsafe(id);
  const key = sources.key(id), rest = sources.get(id)?.rest ?? PICTURE_TIME;
  useEffect(() => {
    if (animationPrefs.usable(id) && !sources.grows(id)) { setDrawn(drawPicture(ref.current!, id, rest)); return; }
    let here = true;
    setDrawn(false);
    animationPrefs.ready(id).then(() => (here ? drawStill(ref.current!, id, sources.get(id)?.rest) : false)).then((ok) => { if (here) setDrawn(ok); }, () => {});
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
