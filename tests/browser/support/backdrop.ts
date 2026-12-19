// What's drawn behind the desktop, to compare.

import type { Page } from '@playwright/test';

/** The picture behind the desktop, made small. */
export const picture = (page: Page) => page.locator('.backdrop-shader').evaluate((c: HTMLCanvasElement) => {
  const small = Object.assign(document.createElement('canvas'), { width: 64, height: 40 }), g = small.getContext('2d')!;
  g.drawImage(c, 0, 0, 64, 40);
  return g.getImageData(0, 0, 64, 40).data.join();
});
/** How far apart two are, on average (of 255). */
export const difference = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => s.split(',').map(Number));
  return x.reduce((sum, v, i) => sum + Math.abs(v - y[i]), 0) / x.length;
};
