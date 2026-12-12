import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomCursor } from '../CustomCursor';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function cursorState(container: HTMLElement, name: string) {
  const rules = container.querySelector('style')!.textContent!;
  const rule = rules.split(`--cursor-${name}: `)[1].split(';')[0];
  const [, data, x, y, fallback] = rule.match(/^url\("data:image\/svg\+xml,([^"]+)"\) (\d+) (\d+), ([\w-]+)$/)!;
  const svg = new DOMParser().parseFromString(decodeURIComponent(data), 'image/svg+xml').documentElement;
  expect(svg.localName).toBe('svg');
  return {
    size: [Number(svg.getAttribute('width')), Number(svg.getAttribute('height'))],
    hotspot: [Number(x), Number(y)],
    fallback,
  };
}

describe('Native Nodal cursors', () => {
  it('uses double-size artwork with a tip or center hotspot and a native fallback', () => {
    const { container } = render(<CustomCursor theme="light" aiActive={false} />);
    expect(cursorState(container, 'default')).toEqual({ size: [40, 40], hotspot: [6, 5], fallback: 'default' });
    expect(cursorState(container, 'pointer')).toEqual({ size: [44, 44], hotspot: [22, 22], fallback: 'pointer' });
    expect(cursorState(container, 'pressed')).toEqual(cursorState(container, 'pointer'));
    expect(cursorState(container, 'grab')).toEqual({ size: [48, 48], hotspot: [24, 24], fallback: 'grab' });
    expect(cursorState(container, 'grabbing')).toEqual({ size: [48, 48], hotspot: [24, 24], fallback: 'grabbing' });
    expect(cursorState(container, 'text')).toEqual({ size: [24, 40], hotspot: [12, 20], fallback: 'text' });
    expect(cursorState(container, 'resize')).toEqual({ size: [40, 40], hotspot: [20, 20], fallback: 'nwse-resize' });
  });

  it('keeps artwork aligned across theme and AI changes without tracking mouse movement', () => {
    const listener = vi.spyOn(window, 'addEventListener');
    const { container, rerender } = render(<CustomCursor theme="light" aiActive={false} />);
    const light = container.textContent;
    rerender(<CustomCursor theme="dark" aiActive={false} />);
    expect(container.textContent).not.toBe(light);
    rerender(<CustomCursor theme="dark" aiActive />);
    expect(cursorState(container, 'default')).toEqual({ size: [64, 64], hotspot: [18, 17], fallback: 'default' });
    expect(cursorState(container, 'grab').hotspot).toEqual([32, 32]);
    expect(container.querySelector('div')).toBeNull();
    expect(listener.mock.calls.some(([name]) => name === 'pointermove' || name === 'mousemove')).toBe(false);
  });
});
