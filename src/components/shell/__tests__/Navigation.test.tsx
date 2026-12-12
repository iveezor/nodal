import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProvider } from '../../../state/workspaceStore';
import { Sidebar } from '../Sidebar';
import { TopBar } from '../TopBar';

const startupFile = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: () => false,
  windowIsMaximized: async () => false,
  windowIsFullscreen: async () => false,
  getWorkspaceTree: async () => ({ entries: [], recentFiles: [] }),
  getStartupOpenFile: startupFile,
  openCanvas: async (path: string) => ({
    path,
    relPath: 'Games/Levels/Sky Islands.nodal',
    document: { title: 'Sky Islands' },
    assets: {},
  }),
  mcpScanClients: async () => ({}),
  mcpGetActiveCanvasLinks: async () => [],
  onExternalOpenFile: () => () => {},
  onAiLiveEvent: async () => () => {},
}));

async function mountShell() {
  document.documentElement.dataset.theme = 'dark';
  const onExportCanvas = vi.fn();
  await act(async () => {
    render(
      <WorkspaceProvider>
        <Sidebar />
        <TopBar
          zoomPercent={100}
          onResetZoom={vi.fn()}
          onSaveNow={vi.fn()}
          onExportCanvas={onExportCanvas}
        />
      </WorkspaceProvider>,
    );
  });
  return { bar: within(screen.getByRole('banner')), onExportCanvas };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.breathing;
  localStorage.clear();
});

describe('Shell navigation', () => {
  it('keeps creation in the workspace and prevents focus inside a collapsed sidebar', async () => {
    const { bar } = await mountShell();
    expect(bar.queryByText('New Canvas')).toBeNull();
    expect(screen.getByRole('button', { name: 'New canvas' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
    const sidebar = document.getElementById('nodal-workspace-sidebar')!;
    expect(sidebar.hasAttribute('inert')).toBe(true);
    fireEvent.click(bar.getByRole('button', { name: 'Expand sidebar' }));
    expect(sidebar.hasAttribute('inert')).toBe(false);
  });

  it('preserves canvas actions and a single route home for deep paths', async () => {
    startupFile.mockResolvedValueOnce('/workspace/Games/Levels/Sky Islands.nodal');
    const { bar, onExportCanvas } = await mountShell();
    expect(bar.getByText('Sky Islands.nodal')).toBeTruthy();
    fireEvent.click(bar.getByRole('button', { name: 'Export' }));
    expect(onExportCanvas).toHaveBeenCalledOnce();
    fireEvent.click(bar.getByRole('button', { name: 'Back to Home' }));
    expect(bar.getByText('Home')).toBeTruthy();
    expect(bar.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('keeps sidebar, toolbar and saved theme in sync after rapid toggles', async () => {
    const { bar } = await mountShell();
    const button = bar.getByRole('button', { name: 'Switch to Light Mode' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('nodal-theme')).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('changes theme immediately when breathing visuals are off', async () => {
    localStorage.setItem('nodal-pref-breathing', 'false');
    const { bar } = await mountShell();
    fireEvent.click(bar.getByRole('button', { name: 'Switch to Light Mode' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
