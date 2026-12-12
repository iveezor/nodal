import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cullVisibleNodes, getNodesInMarquee, screenToWorld, zoomAtPoint } from '../../../lib/canvasMath';
import { createNodeByType } from '../../../state/canvasStore';
import { layerTransform, useCanvasCamera, wheelExponent } from '../useCanvasCamera';

const view = { x: 50, y: -40, zoom: 1 };
const anchor = { x: 340, y: 250 };
const size = { width: 1440, height: 900 };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.breathing;
});

function camera() {
  let next: FrameRequestCallback;
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const raf = vi.fn((fn: FrameRequestCallback) => { next = fn; return 1; });
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const dispatch = vi.fn();
  const { result, unmount } = renderHook(() => useCanvasCamera(view, size, dispatch));
  return { result, dispatch, raf, unmount, step: (ms: number) => {
    now += ms;
    act(() => next(now));
  } };
}

describe('Canvas camera', () => {
  it('coalesces pan events and commits the last movement on release between frames', () => {
    const { result, raf, dispatch, step } = camera();
    act(() => {
      result.current.panTo({ ...view, x: 105 });
      result.current.panTo({ ...view, x: 128 });
    });
    expect(raf).toHaveBeenCalledTimes(1);
    step(16);
    expect(result.current.view.x).toBe(128);
    expect(dispatch).not.toHaveBeenCalled();
    const end = { ...view, x: 148 };
    act(() => {
      result.current.panTo(end);
      result.current.cancelCameraAnim();
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_VIEWPORT', viewport: end });
  });

  it('coalesces wheel input, keeps the anchor fixed and commits only after settling', () => {
    const { result, dispatch, raf, step } = camera();
    act(() => {
      result.current.zoomBy(1.1, anchor, 180);
      result.current.zoomBy(1.1, anchor, 180);
    });
    expect(raf).toHaveBeenCalledTimes(1);
    step(32);
    expect(result.current.view.zoom).toBeGreaterThan(1);
    expect(result.current.view.zoom).toBeLessThan(1.21);
    expect(result.current.base).toBe(view);
    expect(screenToWorld(anchor, result.current.view).x).toBeCloseTo(290);
    expect(screenToWorld(anchor, result.current.view).y).toBeCloseTo(290);
    expect(dispatch).not.toHaveBeenCalled();
    step(160);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].viewport.zoom).toBeCloseTo(1.21);
    expect(result.current.transform).toBeUndefined();
  });

  it('reverses from the visible scale and commits that position on pointer down', () => {
    const { result, dispatch, step } = camera();
    act(() => result.current.zoomBy(2, anchor, 180));
    step(30);
    const midway = result.current.view;
    act(() => result.current.zoomBy(.95, anchor, 180));
    step(30);
    expect(result.current.view.zoom).toBeLessThan(midway.zoom);
    const visible = result.current.view;
    act(() => result.current.cancelCameraAnim());
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_VIEWPORT', viewport: visible });
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });

  it('switches to sharp detail on long zooms and cancels a pending frame on unmount', () => {
    const { result, unmount, step } = camera();
    act(() => result.current.zoomBy(10, anchor, 180));
    step(85);
    expect(result.current.base.zoom).toBeGreaterThan(2);
    expect(result.current.base).toEqual(result.current.view);
    unmount();
    expect(cancelAnimationFrame).toHaveBeenCalled();
  });

  it('respects reduced motion and clamps large wheel and pinch events', () => {
    document.documentElement.dataset.breathing = 'off';
    const { result, dispatch, raf } = camera();
    act(() => result.current.zoomBy(20, anchor, 180));
    expect(dispatch.mock.calls[0][0].viewport.zoom).toBe(3);
    expect(raf).not.toHaveBeenCalled();
    expect(wheelExponent(120, 0, true)).toBe(-.22);
    expect(wheelExponent(-3, 1, false)).toBeCloseTo(.1344);
    expect(wheelExponent(1, 2, false)).toBeCloseTo(-.175);
  });

  it('projects a scaled layer around the pointer even on a translated canvas', () => {
    expect(layerTransform(view, zoomAtPoint(view, anchor, 2))).toBe('translate3d(-340px, -250px, 0) scale(2)');
  });

  it('keeps the visible bottom of a tall expanded profile and culls it when fully outside', () => {
    const creator = createNodeByType('creator', { x: 50, y: 12 }, [], { initialData: { expanded: true } });
    creator.height = 268;
    const zoomed = { x: -440, y: -1420, zoom: 3 };
    const heights = new WeakMap();
    const visible = () => cullVisibleNodes([creator], size, zoomed, 320, undefined, heights);
    expect(visible()).toEqual([creator]);
    const box = { x: 100, y: 530, width: 30, height: 25 };
    expect(getNodesInMarquee(box, [creator], heights)).toEqual([]);
    heights.set(creator, 764);
    expect(getNodesInMarquee(box, [creator], heights)).toEqual([creator.id]);
    expect(visible()).toEqual([creator]);
    zoomed.y = -3000;
    expect(visible()).toEqual([]);
  });
});
