import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeView } from '../HomeView';

const workspace = {
  tree: {
    entries: [
      { name: 'Worlds', kind: 'folder', children: [{ kind: 'file' }, { kind: 'file' }] },
      { name: 'UI', kind: 'folder', children: [{ kind: 'file' }] },
    ],
    recentFiles: [
      { absPath: '/Worlds/Sky.nodal', relPath: 'Worlds/Sky.nodal' },
      { absPath: '/UI/Menu.nodal', relPath: 'UI/Menu.nodal' },
    ],
  },
  activeCanvas: null as object | null,
  mcpOverview: { clients: [{ name: 'Claude', connected: false }] },
  openCanvasByPath: vi.fn(),
  createNewCanvas: vi.fn(),
  quickImportUrlFromHome: vi.fn(),
  importNodalFileToWorkspace: vi.fn(),
  openSettings: vi.fn(),
};

vi.mock('../../../state/workspaceStore', () => ({ useWorkspace: () => workspace }));
vi.mock('../CanvasCard', () => ({
  CanvasCard: ({ entry }: {entry: {relPath: string}}) => <div>{entry.relPath}</div>,
}));

const button = (name: string | RegExp) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  workspace.activeCanvas = null;
  workspace.mcpOverview.clients[0].connected = false;
});

describe('Home', () => {
  it('focuses the paste field from the guide and submits a trimmed link only once', async () => {
    let finish!: () => void;
    workspace.quickImportUrlFromHome.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    render(<HomeView />);
    const input = screen.getByRole('textbox', { name: 'Paste a reference link' });
    fireEvent.click(button(/Paste a reference/));
    expect(document.activeElement).toBe(input);
    const arrow = button('Create canvas from link') as HTMLButtonElement;
    expect(arrow.disabled).toBe(true);
    fireEvent.change(input, { target: { value: '  https://example.org/level  ' } });
    fireEvent.click(arrow);
    fireEvent.submit(input.closest('form')!);
    expect(workspace.quickImportUrlFromHome).toHaveBeenCalledExactlyOnceWith('https://example.org/level');
    expect(arrow.disabled).toBe(true);
    finish();
    await waitFor(() => expect(arrow.disabled).toBe(false));
  });

  it('counts nested boards, filters recents and opens the selected folder’s latest board', () => {
    render(<HomeView />);
    expect(screen.getByText('3 local canvases')).toBeTruthy();
    fireEvent.click(button('UI'));
    expect(button('UI').getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('Worlds/Sky.nodal')).toBeNull();
    fireEvent.click(button(/Organize on canvas/));
    expect(workspace.openCanvasByPath).toHaveBeenCalledWith('/UI/Menu.nodal');
    fireEvent.click(button('All'));
    expect(screen.getByText('Worlds/Sky.nodal')).toBeTruthy();
  });

  it('offers one blank canvas action, import, and direct access to MCP settings', () => {
    const { rerender } = render(<HomeView />);
    fireEvent.click(button('New Canvas'));
    expect(workspace.createNewCanvas).toHaveBeenCalledWith('', 'Untitled Canvas', 'blank');
    fireEvent.click(button('Import .nodal'));
    expect(workspace.importNodalFileToWorkspace).toHaveBeenCalledWith('');
    fireEvent.click(button('Set up MCP'));
    expect(workspace.openSettings).toHaveBeenCalledWith('mcp');
    workspace.mcpOverview.clients[0].connected = true;
    rerender(<HomeView />);
    expect(button('MCP connected').title).toContain('Claude');
  });

  it('counts only board returns, collapses on the third and remembers either override', () => {
    render(<HomeView />).unmount();
    workspace.activeCanvas = {};
    for (let count = 1; count < 3; count++) {
      const home = render(<HomeView />);
      expect(button('Hide quick guide').getAttribute('aria-expanded')).toBe('true');
      home.unmount();
    }
    const third = render(<HomeView />);
    expect(button('Show quick guide').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button('Show quick guide'));
    third.unmount();
    const fourth = render(<HomeView />);
    fireEvent.click(button('Hide quick guide'));
    fourth.unmount();
    render(<HomeView />);
    expect(screen.queryByRole('button', { name: /Organize on canvas/ })).toBeNull();
  });
});
