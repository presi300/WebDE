// A small picture of an animated wallpaper, for Settings. With `lively` it
// moves while its card is pointed at, if it may on this device.

import { useEffect, useRef, useState } from 'react';
import { wallpaperCss } from '../../shell/wallpapers';
import { weight } from './motion';
import { animationPrefs, reducedMotion } from './prefs';
import { drawPicture } from './shaders';

const WIDTH = 320, HEIGHT = 180;
/** The time it starts from, as drawPicture's. */
const TIME = 24;

export function ShaderPicture({ id, value, className, lively }: { id: string; value: string; className?: string; lively?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(true);
  useEffect(() => { setDrawn(drawPicture(ref.current!, id)); }, [id]);
  useEffect(() => {
    const canvas = ref.current, card = lively && canvas?.closest('.k-card');
    if (!canvas || !card) return;
    let frame = 0, time = TIME, at = 0;
    const tick = (now: number) => {
      time += Math.min(0.1, (now - at) / 1000) * 1.5;
      at = now;
      drawPicture(canvas, id, time);
      frame = requestAnimationFrame(tick);
    };
    const enter = () => {
      const ms = animationPrefs.speed(id);
      if (frame || reducedMotion() || animationPrefs.animate === 'off' || (ms !== undefined && weight(ms) === 'heavy')) return;
      at = performance.now();
      frame = requestAnimationFrame(tick);
    };
    const leave = () => { cancelAnimationFrame(frame); frame = 0; };
    card.addEventListener('pointerenter', enter);
    card.addEventListener('pointerleave', leave);
    return () => { leave(); card.removeEventListener('pointerenter', enter); card.removeEventListener('pointerleave', leave); };
  }, [id, lively]);
  // (Its plain stand-in shows where the browser can't draw it.)
  return <canvas ref={ref} width={WIDTH} height={HEIGHT} className={className} style={drawn ? undefined : { background: wallpaperCss(value) }} />;
}
