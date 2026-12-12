import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { handleDesktopDrop } from './desktopDrop';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const drop = { x: 350, y: 260, board: '/tmp/Board + שלום.nodal', images: [], skipped: false };

function pointAt(className: string) {
  const target = document.createElement('div');
  target.className = className;
  document.body.append(target);
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target });
}

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(document, 'elementFromPoint');
  vi.clearAllMocks();
});

describe('Native Linux drop routing', () => {
  it.each(['nodal-home-scroll', 'nodal-sidebar'])('imports a board on %s', async className => {
    pointAt(className);
    const open = vi.fn();
    await handleDesktopDrop(drop, open, vi.fn());
    expect(open).toHaveBeenCalledExactlyOnceWith(drop.board);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('ignores files over the settings panel', async () => {
    pointAt('nodal-settings');
    const open = vi.fn();
    await handleDesktopDrop(drop, open, vi.fn());
    expect(open).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('shows feedback for unsupported or oversized images without leaving the board', async () => {
    pointAt('nodal-canvas-root');
    const warn = vi.fn();
    const open = vi.fn();
    await handleDesktopDrop({ ...drop, skipped: true }, open, warn);
    expect(warn).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
  });
});
