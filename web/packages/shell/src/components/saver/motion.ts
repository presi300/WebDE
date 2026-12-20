// How a shader's picture moves: its clock, and how many pixels it's drawn
// with on this device.

/** Seconds, about, to get going and to come to rest. */
const SPEEDS_UP = 1.1;
const SLOWS_DOWN = 0.75;
/** Slower than this is standing still. */
const STILL = 0.004;
/** A gap between frames counts as this much at most, in seconds (the tab was
 * hidden, the computer asleep). */
const MAX_GAP = 0.1;

/** A shader's time: it gets going gently, and comes to rest gently on
 * whatever picture it has reached. */
export class ShaderClock {
  speed = 0;
  /** How much faster than the clock on the wall it runs, once it's going. */
  pace = 1;
  constructor(public time: number) {}

  /** `dt` seconds later. Whether it's (still) moving. */
  step(dt: number, moving: boolean): boolean {
    const target = moving ? 1 : 0;
    const d = Math.min(MAX_GAP, Math.max(0, dt));
    this.speed += (target - this.speed) * (1 - Math.exp(-d / (moving ? SPEEDS_UP : SLOWS_DOWN)));
    if (!moving && this.speed < STILL) this.speed = 0;
    this.time += d * this.speed * this.pace;
    return moving || this.speed > 0;
  }
}

/** Shaders that go on from their last frame are made for this many frames a
 * second of their time: some count frames instead of looking at the clock. */
export const FRAME_RATE = 30;
/** More frames than this at once only make a slow device slower. */
const MAX_AT_ONCE = 3;

/** How many frames one of those is to draw, once `seconds` of its time have
 * gone by since the last: none yet when it's slowed down, several when it's
 * fast. */
export const framesDue = (seconds: number) => Math.min(MAX_AT_ONCE, Math.floor(seconds * FRAME_RATE + 0.1)); // (screens aren't exact)

/** How a frame's time at the screen's full size feels, in ms. */
const LIGHT = 4, FINE = 12;
export const weight = (ms: number): 'light' | 'fine' | 'heavy' => (ms < LIGHT ? 'light' : ms < FINE ? 'fine' : 'heavy');

/** The picture's size, as a share of the screen's width and height: fewer
 * pixels where the full size is too much. */
export const LEVELS = [1, 0.7, 0.5, 0.35];
/** A frame should take this long at most, in ms: at 30 a second, that leaves
 * the graphics chip mostly idle. */
const BUDGET = 10;
/** Slower than this even at the smallest size, in ms: not worth moving. */
const TOO_SLOW = 25;

/** The level to start at, for a frame that takes `ms` at full size; null:
 * too slow at any. */
export function startLevel(ms: number): number | null {
  const at = LEVELS.findIndex((l) => ms * l * l <= BUDGET);
  if (at >= 0) return at;
  return ms * LEVELS[LEVELS.length - 1] ** 2 <= TOO_SLOW ? LEVELS.length - 1 : null;
}

/** A single frame at most takes about this long, in ms: longer ones hold up
 * the page, and the whole screen on some devices. */
const ONE_FRAME = 60;
/** Nor are there ever fewer pixels than this share of the width and height. */
const COARSEST = 0.05;

/** The size to draw one resting picture at. */
export const restSize = (ms: number) => (ms <= ONE_FRAME ? 1 : Math.max(COARSEST, Math.sqrt(ONE_FRAME / ms)));

/** Whether it can't move at all here, even when it's asked to: it would hold
 * up everything else. */
export const hopeless = (ms: number) => ms * LEVELS[LEVELS.length - 1] ** 2 > 2 * ONE_FRAME;

/** Frames are looked at for this long at a time, in ms. */
const WINDOW = 2000;
/** The page's frames come this far apart when the device can't keep up, in ms. */
const LATE = 40;

/** Watches whether the device keeps up while it moves: one that's hot, on
 * battery or busy gets slower than it was when tested. */
export class KeepsUp {
  private spent = 0;
  private frames = 0;

  /** A frame, `ms` after the one before. Whether it's been too slow lately. */
  frame(ms: number): boolean {
    if (ms > 1000) { this.spent = this.frames = 0; return false; } // asleep, or hidden
    this.spent += ms;
    this.frames++;
    if (this.spent < WINDOW) return false;
    const late = this.spent / this.frames > LATE;
    this.spent = this.frames = 0;
    return late;
  }
}
