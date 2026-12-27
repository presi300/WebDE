// Widgets, wherever they are: the desktop has some, and so has the panel
// over games. What there is to add, change and move, in the shell's settings.

import type { ComponentType } from 'react';
import type { Session } from '@webde/client';
import { shell, uid, type ShellConfig, type Widget, type WidgetSize } from '../../shell/config';
import type { LucideIcon } from '@webde/kit';

/** Where widgets are kept. */
export type Place = 'desktop' | 'overlay';

export type Category = 'time' | 'weather' | 'system' | 'media' | 'notes';

export interface WidgetProps {
  /** The session in front, if any. */
  s: Session | null;
  size: WidgetSize;
  /** Its settings and state, with its defaults filled in. */
  props: Record<string, any>;
  set: (change: Record<string, unknown>) => void;
  /** Drawn small, to choose from: made-up contents where there are none, and
   * nothing asked of anybody. */
  sample?: boolean;
  /** Over a game, where a full-screen window doesn't cover it. */
  over?: boolean;
  /** Open its settings (nothing happens in a sample). */
  openSettings: () => void;
}

/** A kind of widget. One in the registry is offered on the desktop and over
 * games alike. */
export interface WidgetDef {
  name: string;
  description: string;
  /** More words it's found by. */
  words?: string;
  icon: LucideIcon;
  category: Category;
  /** The sizes it comes in; the first is what it gets unless asked. */
  sizes: readonly WidgetSize[];
  props?: Record<string, unknown>;
  /** What it shows as a sample, over its defaults. */
  sampleProps?: Record<string, unknown>;
  /** Whether it's offered here. One that was added stays, and says itself
   * what's missing. */
  when?: () => boolean;
  View: ComponentType<WidgetProps>;
  /** Its settings, besides its size. */
  Settings?: ComponentType<WidgetProps>;
}

const list = (c: ShellConfig, place: Place) => c[place].widgets;

export function changeWidget(place: Place, id: string, change: (w: Widget) => Widget) {
  shell.update((c) => { c[place].widgets = list(c, place).map((w) => (w.id === id ? change(w) : w)); return c; });
}

export function removeWidget(place: Place, id: string) {
  shell.update((c) => { c[place].widgets = list(c, place).filter((w) => w.id !== id); return c; });
}

export function addWidget(place: Place, type: string, size: WidgetSize, more: Partial<Widget> = {}) {
  const w: Widget = { id: uid(), type, size, ...freeSpot(place, size), ...more };
  shell.update((c) => { list(c, place).push(w); return c; });
  return w.id;
}

/** The boards on the page now, for finding room on them. */
export const boards = new Map<Place, HTMLElement>();

/** From the board's edges, and between widgets. */
export const MARGIN = 24;
const GAP = 16;

/** Where a new widget covers no other: down from the top left, then further
 * right. With no room anywhere, a little off the corner. */
function freeSpot(place: Place, size: WidgetSize): { x: number; y: number } {
  const board = boards.get(place);
  if (!board) return { x: MARGIN, y: MARGIN };
  const cell = parseFloat(getComputedStyle(board).fontSize) * CELL_EM;
  const across = size === 'M' || size === 'L' ? cell * 2 + GAP : cell, down = size === 'L' ? cell * 2 + GAP : cell;
  const at = board.getBoundingClientRect();
  const taken = [...board.querySelectorAll('.widget')].map((el) => el.getBoundingClientRect())
    .map((r) => ({ x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height }));
  for (let x = MARGIN; x + across + MARGIN <= at.width; x += cell + GAP) {
    for (let y = MARGIN; y + down + MARGIN <= at.height; y += cell + GAP) {
      if (!taken.some((t) => x < t.x + t.w + GAP / 2 && t.x < x + across + GAP / 2 && y < t.y + t.h + GAP / 2 && t.y < y + down + GAP / 2)) return { x: Math.round(x), y: Math.round(y) };
    }
  }
  return { x: MARGIN * 2, y: MARGIN * 2 };
}

/** A cell's side in the text's size (as --widget-cell in widgets.css): 160 px
 * at the usual 13. */
const CELL_EM = 160 / 13;
