import { afterEach, expect, it, vi } from 'vitest';
import { smoothCursor } from './cursor';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('interpolates in world coordinates, never replays stale points and stops on leave', () => {
  let now = 0;
  let frame: FrameRequestCallback | undefined;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => {
    frame = fn;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    frame = undefined;
  });
  const paint = vi.fn();
  const move = smoothCursor(paint);
  move({ x: 0, y: 20 });
  now = 40;
  move({ x: 40, y: 0 });
  frame!(60);
  expect(paint).toHaveBeenLastCalledWith({ x: 20, y: 10 });
  now = 60;
  move({ x: 0, y: -10 });
  frame!(80);
  expect(paint).toHaveBeenLastCalledWith({ x: 0, y: -10 });
  now = 90;
  move({ x: 12, y: 24 });
  move(null);
  expect(paint).toHaveBeenLastCalledWith(null);
  expect(frame).toBeUndefined();
  move({ x: 50, y: -35 });
  expect(paint).toHaveBeenLastCalledWith({ x: 50, y: -35 });
});

it('respects reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  const paint = vi.fn();
  const move = smoothCursor(paint);
  move({ x: 0, y: 0 });
  move({ x: 20, y: 40 });
  expect(paint).toHaveBeenLastCalledWith({ x: 20, y: 40 });
});
