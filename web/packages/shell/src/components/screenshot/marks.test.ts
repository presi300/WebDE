import { describe, expect, test } from 'vitest';
import { boxOf, changed, cropTo, markAt, moved, redone, undone, type Doc, type History, type Mark } from './marks';

const common = { color: '#ff5c5c', size: 4 };
const arrow: Mark = { ...common, id: 1, type: 'arrow', from: { x: 0, y: 0 }, to: { x: 100, y: 100 } };
const box: Mark = { ...common, id: 2, type: 'box', box: { x: 10, y: 10, w: 200, h: 100 } };
const hide: Mark = { ...common, id: 3, type: 'hide', box: { x: 300, y: 0, w: 50, h: 50 } };
const text: Mark = { ...common, id: 4, type: 'text', at: { x: 0, y: 300 }, text: 'Hello' };
const measure = () => ({ w: 60, h: 20 });
const at = (x: number, y: number, marks: Mark[] = [arrow, box, hide, text]) => markAt(marks, { x, y }, 2, measure)?.id;

describe('finding the mark under the pointer', () => {
  test('on its lines, with some slack', () => {
    expect(at(62, 60)).toBe(1);
    expect(at(210, 60)).toBe(2);
    expect(at(150, 60), 'inside a box is what the box is around').toBeUndefined();
    expect(at(325, 25), 'a hidden part is solid').toBe(3);
    expect(at(30, 310)).toBe(4);
  });
  test('the top one', () => {
    const over: Mark = { ...hide, id: 9, box: { x: 40, y: 40, w: 20, h: 20 } };
    expect(at(50, 50, [arrow, over])).toBe(9);
    expect(at(50, 50, [over, arrow])).toBe(1);
  });
});

test('a moved mark keeps its shape', () => {
  expect(moved(arrow, 5, -5)).toMatchObject({ from: { x: 5, y: -5 }, to: { x: 105, y: 95 } });
  expect(moved(box, 5, -5)).toMatchObject({ box: { x: 15, y: 5, w: 200, h: 100 } });
});

test('a box can be dragged in any direction', () => {
  expect(boxOf({ x: 30, y: 40 }, { x: 10, y: 20 })).toEqual({ x: 10, y: 20, w: 20, h: 20 });
});

test('cropping stays inside what’s left of the picture, in whole pixels', () => {
  const crop = { x: 100, y: 100, w: 300, h: 200 };
  expect(cropTo(crop, { x: 50, y: 150.4, w: 100.2, h: 500 })).toEqual({ x: 100, y: 150, w: 50, h: 150 });
  expect(cropTo(crop, { x: 100, y: 100, w: 0, h: 0 })).toMatchObject({ w: 1, h: 1 });
});

describe('undo', () => {
  const doc = (...marks: Mark[]): Doc => ({ marks, crop: { x: 0, y: 0, w: 1, h: 1 } });
  const start: History = { past: [], now: doc(), future: [] };
  test('goes back and forth', () => {
    const two = changed(changed(start, doc(arrow)), doc(arrow, box));
    expect(undone(two).now.marks).toEqual([arrow]);
    expect(undone(undone(undone(two))).now.marks).toEqual([]);
    expect(redone(undone(two)).now.marks).toEqual([arrow, box]);
    expect(changed(undone(two), doc(hide)).future, 'a new step ends what could be redone').toEqual([]);
  });
  test('a slider’s drag is one step', () => {
    const h = changed(changed(changed(start, doc(arrow)), doc({ ...arrow, size: 5 }), 'size'), doc({ ...arrow, size: 6 }), 'size');
    expect(undone(h).now.marks).toEqual([arrow]);
    expect(undone(changed(undone(h), doc(box), 'size')).now.marks, 'after an undo, a new one').toEqual([arrow]);
  });
});
