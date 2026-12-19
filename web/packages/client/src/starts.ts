// How a window that moves again after a rest is shown in its first seconds,
// measured by the network worker for the session's log. A browser may be slow
// just then (its GPU has rested too), and nothing else tells: the session sees
// video arrive, not when it's on screen.

/** It had rested if nothing moved in it for this long (ms). */
const REST = 5000;
/** Pictures at most this far apart (ms) are motion; a blinking caret isn't. */
const MOTION = 200;
/** How many seconds are measured. */
const SECONDS = 6;
/** Fewer pictures than this in all of them aren't worth telling. */
const FEWEST = 30;

/** Each list has a number for each second. */
export interface Start {
  id: number;
  /** For how long it had rested (s); null: it's new here. */
  rested: number | null;
  /** Pictures that came, and that were drawn. */
  came: number[];
  drawn: number[];
  /** Refreshes of the screen. */
  refreshes: number[];
  /** The longest a picture took from coming to being drawn (ms). */
  slowest: number[];
}

/** `report` gets each start once it's over; `refresh` calls back at the
 * screen's next refresh. */
export function watchStarts(report: (start: Start) => void, refresh: (then: () => void) => void, clock = () => performance.now()) {
  const windows = new Map<number, { last: number; moved: number | null }>();
  const going = new Map<number, { at: number; start: Start }>();
  let refreshing = false;

  function add(id: number, what: (start: Start, second: number) => void) {
    const g = going.get(id);
    if (!g) return;
    const second = Math.floor((clock() - g.at) / 1000);
    if (second < SECONDS) what(g.start, second);
  }
  function onRefresh() {
    refreshing = going.size > 0;
    if (!refreshing) return;
    for (const id of going.keys()) add(id, (s, i) => { s.refreshes[i]++; });
    refresh(onRefresh);
  }

  return {
    /** A picture of window `id` came. */
    came(id: number) {
      const now = clock(), w = windows.get(id);
      if (!w) { windows.set(id, { last: now, moved: null }); return; }
      if (now - w.last <= MOTION) {
        if (!going.has(id) && (w.moved === null || now - w.moved > REST)) {
          const zeros = () => Array<number>(SECONDS).fill(0);
          const rested = w.moved === null ? null : Math.round((now - w.moved) / 1000);
          going.set(id, { at: now, start: { id, rested, came: zeros(), drawn: zeros(), refreshes: zeros(), slowest: zeros() } });
          if (!refreshing) { refreshing = true; refresh(onRefresh); }
        }
        w.moved = now;
      }
      w.last = now;
      add(id, (s, i) => { s.came[i]++; });
    },
    /** One that came at `arrived` was drawn. */
    drew(id: number, arrived: number) {
      add(id, (s, i) => { s.drawn[i]++; s.slowest[i] = Math.max(s.slowest[i], Math.round(clock() - arrived)); });
    },
    /** Once a second: tell of those that are over. */
    tick() {
      for (const [id, { at, start }] of going) {
        if (clock() - at < SECONDS * 1000) continue;
        going.delete(id);
        if (start.came.reduce((a, b) => a + b) >= FEWEST) report(start);
      }
    },
    /** The window is gone. */
    gone(id: number) { windows.delete(id); going.delete(id); },
  };
}
