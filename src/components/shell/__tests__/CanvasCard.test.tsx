import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecentFileEntry } from '../../../types/nodal';
import { CanvasCard } from '../CanvasCard';

const workspace = {
  openCanvasByPath: vi.fn(),
  renameWorkspaceEntry: vi.fn(),
  deleteWorkspaceEntry: vi.fn(),
  pushToast: vi.fn(),
  isTauri: true,
  saveStatus: 'saved',
  activeCanvas: null as { path: string } | null,
};

vi.mock('../../../state/workspaceStore', () => ({ useWorkspace: () => workspace }));
vi.mock('../CanvasPreview', () => ({ CanvasPreview: () => null }));

const entry: RecentFileEntry = {
  name: 'Sky Islands.nodal',
  absPath: '/workspace/Roblox/Sky Islands.nodal',
  relPath: 'Roblox/Sky Islands.nodal',
  folderLabel: 'Roblox',
  tags: [],
  updatedAt: '2026-12-01T18:00:00.000Z',
  nodeCount: 1,
};

const trigger = () => screen.getByRole('button', { name: /Actions for/ });
const item = (name: RegExp) => screen.getByRole('menuitem', { name });

describe('Home canvas card', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    workspace.saveStatus = 'saved';
    workspace.activeCanvas = null;
  });

  it('shows the title without the extension and opens the exact file', () => {
    render(<CanvasCard entry={entry} />);
    fireEvent.click(screen.getByText('Sky Islands'));
    expect(workspace.openCanvasByPath).toHaveBeenCalledWith(entry.absPath);
    expect(screen.getByText('1 node')).toBeTruthy();
  });

  it('navigates the menu and restores focus without opening the canvas', () => {
    render(<CanvasCard entry={entry} />);
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(item(/Open/));
    fireEvent.keyDown(item(/Open/), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item(/Delete/));
    fireEvent.keyDown(item(/Delete/), { key: 'Escape' });
    expect(document.activeElement).toBe(trigger());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(workspace.openCanvasByPath).not.toHaveBeenCalled();
  });

  it('only renames a workspace canvas after a valid name is submitted', () => {
    render(<CanvasCard entry={entry} />);
    fireEvent.click(trigger());
    fireEvent.click(item(/Rename/));
    const input = screen.getByRole('textbox', { name: 'Canvas name' });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '../outside' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(workspace.renameWorkspaceEntry).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'New islands.nodal' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(workspace.renameWorkspaceEntry).toHaveBeenCalledWith(entry.relPath, 'New islands');
    expect(document.activeElement).toBe(trigger());
  });

  it('focuses Cancel and requires a separate destructive action', () => {
    render(<CanvasCard entry={entry} />);
    fireEvent.click(trigger());
    fireEvent.click(item(/Delete/));
    expect(document.activeElement).toBe(screen.getByText('Cancel'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(workspace.deleteWorkspaceEntry).not.toHaveBeenCalled();
    fireEvent.click(trigger());
    fireEvent.click(item(/Delete/));
    fireEvent.click(screen.getByText('Delete file'));
    expect(workspace.deleteWorkspaceEntry).toHaveBeenCalledOnce();
    expect(workspace.deleteWorkspaceEntry).toHaveBeenCalledWith(entry.relPath);
  });

  it('prevents changes to the active file during a save and skips disabled actions', () => {
    workspace.activeCanvas = { path: entry.absPath };
    workspace.saveStatus = 'saving';
    render(<CanvasCard entry={entry} />);
    fireEvent.keyDown(trigger(), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(item(/Copy/));
    expect(item(/Delete/).hasAttribute('disabled')).toBe(true);
    expect(item(/Rename/).hasAttribute('disabled')).toBe(true);
  });

  it('keeps external files read-only and copies their actual path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<CanvasCard entry={{ ...entry, relPath: null }} />);
    fireEvent.click(trigger());
    expect(screen.queryByText(/Delete|Rename/)).toBeNull();
    fireEvent.click(item(/Copy path/));
    expect(writeText).toHaveBeenCalledWith(entry.absPath);
    await waitFor(() => expect(workspace.pushToast).toHaveBeenCalledOnce());
  });
});
