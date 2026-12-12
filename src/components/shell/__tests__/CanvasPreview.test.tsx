import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as ipc from '../../../lib/ipc';
import { CanvasPreview } from '../CanvasPreview';

describe('Canvas previews', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses embedded reference art and leaves workspace history unchanged', async () => {
    const before = await ipc.getWorkspaceTree();
    const entry = before.recentFiles.find(file => file.name === 'UI & Icon References.nodal')!;
    const graph = await ipc.previewCanvas(entry.absPath);
    expect(graph.nodes).toHaveLength(entry.nodeCount);
    expect(graph.edges.length).toBeGreaterThan(0);
    expect(graph.images['asset-ui-ref-sheet']).toMatch(/^data:image\/svg\+xml/);
    expect((await ipc.getWorkspaceTree()).recentFiles).toEqual(before.recentFiles);
  });

  it('loads when visible, reuses the same revision, and redraws a changed board', async () => {
    const entry = (await ipc.getWorkspaceTree()).recentFiles.find(file => file.name === 'UI & Icon References.nodal')!;
    const request = vi.spyOn(ipc, 'previewCanvas');
    let reveal: () => void;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        reveal = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {}
    });
    const { container, rerender } = render(<CanvasPreview entry={entry} />);
    expect(request).not.toHaveBeenCalled();
    reveal!();
    await waitFor(() => expect(container.querySelector('image')?.getAttribute('href')).toMatch(/^data:/));
    expect(container.querySelector('path')?.getAttribute('d')).toContain(' C ');
    rerender(<CanvasPreview entry={{ ...entry }} />);
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce({ nodes: [], edges: [], images: {} });
    rerender(<CanvasPreview entry={{ ...entry, updatedAt: 'newer' }} />);
    reveal!();
    expect(await screen.findByText('Empty canvas')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not load remote images and handles unavailable files inline', async () => {
    const entry = (await ipc.getWorkspaceTree()).recentFiles.find(file => file.name === 'Twitter Vector Artists.nodal')!;
    const source = await ipc.previewCanvas(entry.absPath);
    expect(Object.values(source.images).every(url => url.startsWith('data:image/'))).toBe(true);
    render(<CanvasPreview entry={{ ...entry, absPath: 'no-such-board.nodal' }} />);
    expect(await screen.findByText('Preview unavailable')).toBeTruthy();
  });
});
