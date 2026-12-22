/** Drag something with the pointer; `onMove` gets the offset from the start.
 * What it's let go over isn't clicked, if it was moved. */
export function drag(e: React.PointerEvent, onMove: (dx: number, dy: number) => void, onEnd: (moved: boolean) => void) {
  const sx = e.clientX, sy = e.clientY;
  let moved = false;
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    onMove(dx, dy);
  };
  const noClick = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (moved) {
      window.addEventListener('click', noClick, true);
      setTimeout(() => window.removeEventListener('click', noClick, true), 0);
    }
    onEnd(moved);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}
