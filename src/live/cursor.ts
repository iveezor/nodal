import type { Point } from './room';

// Interpolate in canvas coordinates. Panning and zooming project the current
// point immediately, independent of the other editor's packet cadence.
export function smoothCursor(paint: (point: Point | null) => void) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let shown: Point | null = null;
  let frame = 0;
  let last = 0;
  return (target: Point | null) => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const start = performance.now();
    const gap = start - last;
    last = start;
    if (!target || !shown || reduced?.matches || gap > 160) {
      shown = target;
      paint(shown);
      return;
    }
    const from = shown;
    const to = target;
    const duration = Math.min(40, Math.max(16, gap));
    function tick(time: number) {
      const t = Math.max(0, (time - start) / duration);
      if (t >= 1) {
        frame = 0;
        shown = to;
      } else {
        shown = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
        frame = requestAnimationFrame(tick);
      }
      paint(shown);
    }
    frame = requestAnimationFrame(tick);
  };
}
