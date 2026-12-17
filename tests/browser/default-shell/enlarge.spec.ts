// The picture the client library's enlarge.js makes: FSR 1's shaders, run
// without a GPU. (When the network worker uses it is tested in
// net-worker.test.ts.)

import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const SOURCE = readFileSync(new URL('../../../web/packages/client/src/enlarge.js', import.meta.url), 'utf8');

test('enlarges a picture closer to the original than the browser does', async ({ page }) => {
  const got = await page.evaluate(async (source) => {
    const { createEnlarger } = await import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
    const W = 600, H = 400, w = 400, h = 267;
    const canvas = (width: number, height: number) => new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
    // Slanted lines, a red corner at the top left, and nothing at the bottom right.
    const original = canvas(W, H);
    original.fillStyle = '#248';
    original.fillRect(0, 0, W, H);
    original.strokeStyle = '#fd8';
    original.lineWidth = 3;
    for (let x = -H; x < W; x += 25) { original.beginPath(); original.moveTo(x, H); original.lineTo(x + H * 0.7, 0); original.stroke(); }
    original.fillStyle = 'red';
    original.fillRect(0, 0, 60, 60);
    original.clearRect(W - 60, H - 60, 60, 60);
    const small = canvas(w, h);
    small.imageSmoothingQuality = 'high';
    small.drawImage(original.canvas, 0, 0, w, h);

    const plain = canvas(W, H), sharp = canvas(W, H);
    plain.drawImage(small.canvas, 0, 0, W, H);
    sharp.drawImage(createEnlarger({ software: true }).draw(small.canvas, W, H), 0, 0);
    const pixels = (c: OffscreenCanvasRenderingContext2D) => c.getImageData(0, 0, W, H).data;
    const want = pixels(original);
    const off = (c: OffscreenCanvasRenderingContext2D) => pixels(c).reduce((sum, v, i) => sum + (v - want[i]) ** 2, 0) / want.length;
    const at = (x: number, y: number) => [...sharp.getImageData(x, y, 1, 1).data];
    return { plain: off(plain), sharp: off(sharp), corner: at(20, 20), hole: at(W - 20, H - 20) };
  }, SOURCE);
  expect(got.corner).toEqual([255, 0, 0, 255]);
  expect(got.hole).toEqual([0, 0, 0, 0]);
  expect(got.sharp).toBeLessThan(got.plain * 0.8);
});
