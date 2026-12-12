import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clamp, clampZoom, getVisibleWorldRect, interpolateViewport, rectContainsRect, zoomAtPoint,
  type Point, type Size,
} from '../../lib/canvasMath';
import type { ViewportState } from '../../types/nodal';
import type { CanvasAction } from '../../state/canvasStore';

interface Frame {
  view: ViewportState;
  base: ViewportState;
}

interface Motion {
  from: ViewportState;
  target: ViewportState;
  start: number;
  duration: number;
  direction: number;
}

// Normalize wheel units. A large Ctrl+wheel notch is different from the
// small pixel deltas browsers generate for a trackpad pinch.
export function wheelExponent(delta: number, mode: number, pinch: boolean): number {
  const pixels = mode === 1 ? delta * 32 : mode === 2 ? delta * 125 : delta;
  return clamp(-pixels * (pinch ? 0.008 : 0.0014), -0.22, 0.22);
}

export function layerTransform(base: ViewportState, view: ViewportState): string {
  const ratio = view.zoom / base.zoom;
  return `translate3d(${view.x - base.x * ratio}px, ${view.y - base.y * ratio}px, 0) scale(${ratio})`;
}

function reducedMotion() {
  return document.documentElement.dataset.breathing === 'off' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// Move a single composited layer between sharp renders. Keep transient frames
// out of the document, undo stack and workspace-wide snapshot notifications.
export function useCanvasCamera(
  settled: ViewportState,
  size: Size,
  dispatch: React.Dispatch<CanvasAction>,
) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const current = useRef(settled);
  current.current = frame?.view ?? settled;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const motion = useRef<Motion | null>(null);
  const raf = useRef<number | null>(null);
  const lastTick = useRef(0);
  const panTarget = useRef<ViewportState | null>(null);

  const stop = useCallback(() => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    motion.current = null;
    panTarget.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const commit = useCallback((view: ViewportState) => {
    stop();
    setFrame(null);
    dispatch({ type: 'SET_VIEWPORT', viewport: view });
  }, [dispatch, stop]);

  const cancelCameraAnim = useCallback(() => {
    if (panTarget.current) commit(panTarget.current);
    else if (motion.current) commit(current.current);
  }, [commit]);

  const showFrame = useCallback((view: ViewportState) => {
    const bounds = sizeRef.current;
    setFrame(prev => {
      const base = prev?.base ?? settled;
      // Repaint before exposing the outer 320px culling margin. Long zooms
      // also get a fresh high-resolution render halfway through magnification.
      const rebase = view.zoom >= base.zoom * 2 ||
        !rectContainsRect(getVisibleWorldRect(bounds, base, 280), getVisibleWorldRect(bounds, view, 0));
      return { view, base: rebase ? view : base };
    });
  }, [settled]);

  // Pan follows the mouse directly. Coalesce high-rate events and flush the
  // last position on release, even when it arrives before the next frame.
  const panTo = useCallback((view: ViewportState) => {
    panTarget.current = view;
    if (raf.current !== null) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = null;
      if (panTarget.current) showFrame(panTarget.current);
    });
  }, [showFrame]);

  const animateViewportTo = useCallback((target: ViewportState, duration = 240, direction = 0) => {
    if (panTarget.current) return;
    if (reducedMotion()) {
      commit(target);
      return;
    }
    const from = current.current;
    if (from.zoom === target.zoom && from.x === target.x && from.y === target.y) {
      cancelCameraAnim();
      return;
    }
    // A stream of events faster than the refresh rate must not keep resetting
    // the animation clock before it has made any progress.
    const now = performance.now();
    const start = motion.current && direction ? Math.max(lastTick.current, now - 32) : now;
    if (!motion.current) lastTick.current = now;
    motion.current = { from, target, start, duration, direction };
    if (raf.current !== null) return;

    const tick = (now: number) => {
      const m = motion.current;
      if (!m) return;
      lastTick.current = now;
      const progress = clamp((now - m.start) / m.duration, 0, 1);
      if (progress >= 1) {
        commit(m.target);
        return;
      }
      const view = interpolateViewport(m.from, m.target, progress);
      showFrame(view);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [cancelCameraAnim, commit, showFrame]);

  const zoomBy = useCallback((factor: number, anchor: Point, duration: number) => {
    const moving = motion.current;
    const direction = Math.sign(factor - 1);
    if (!direction || !Number.isFinite(factor)) return;
    // Accumulate input even when several notches arrive in one display frame.
    // On reversal, start from what the user actually sees.
    const base = moving?.direction === direction ? moving.target : current.current;
    const zoom = clampZoom(base.zoom * factor);
    if (zoom === base.zoom) {
      if (moving && moving.direction !== direction) cancelCameraAnim();
      return;
    }
    animateViewportTo(zoomAtPoint(base, anchor, zoom), duration, direction);
  }, [animateViewportTo, cancelCameraAnim]);

  return {
    view: frame?.view ?? settled,
    base: frame?.base ?? settled,
    transform: frame ? layerTransform(frame.base, frame.view) : undefined,
    animateViewportTo,
    cancelCameraAnim,
    zoomBy,
    panTo,
  };
}
