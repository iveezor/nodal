import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeByType } from '../../../state/canvasStore';
import { App } from '../../../App';
import { createCanvas, createFolder, getWorkspaceTree, moveEntry, openCanvas, saveCanvas } from '../../../lib/ipc';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

async function mount() {
  await act(async () => { render(<App />); });
}

function row(name: string) {
  return within(screen.getByRole('tree')).getByText(name).closest<HTMLElement>('[role=treeitem]')!;
}

function openMenu(name: string) {
  expect(fireEvent.contextMenu(row(name), { clientX: 200, clientY: 160 })).toBe(false);
  return within(screen.getByRole('menu'));
}

function choose(name: string) {
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

describe('Workspace menus', () => {
  it('suppresses the native menu, allows the canvas menu and switches to the sidebar without opening a file', async () => {
    await createCanvas('', 'Draft board');
    await createCanvas('', 'Design board');
    await mount();
    expect(fireEvent.contextMenu(document.body)).toBe(false);
    expect(fireEvent.contextMenu(screen.getByPlaceholderText('Filter canvases...'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(row('Draft board'));
    const canvas = await screen.findByTestId('nodal-canvas-workspace');
    expect(fireEvent.contextMenu(canvas)).toBe(false);
    expect(screen.getByText('Creator Account')).toBeTruthy();
    const menu = openMenu('Design board');
    expect(menu.getAllByRole('menuitem')).toHaveLength(4);
    expect(screen.queryByText('Creator Account')).toBeNull();
    expect(row('Draft board').getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(row('Design board'));
  });

  it('renames, archives, restores, moves, cancels and confirms deletion through the sidebar', async () => {
    await createCanvas('', 'Original name');
    await createFolder('', 'Boards');
    await mount();
    fireEvent.keyDown(row('Original name'), { key: 'F10', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Rename' }));
    choose('Rename');
    const input = screen.getByLabelText('Canvas name');
    fireEvent.change(input, { target: { value: 'New name' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(row('New name')).toBeTruthy());
    openMenu('New name');
    choose('Archive');
    await waitFor(() => expect(row('New name').getAttribute('aria-description')).toBe('Archive/New name.nodal'));
    openMenu('New name');
    choose('Restore');
    await waitFor(() => expect(row('New name').getAttribute('aria-description')).toBe('New name.nodal'));
    openMenu('New name');
    choose('Move to');
    choose('Boards');
    await waitFor(() => expect(row('New name').getAttribute('aria-description')).toBe('Boards/New name.nodal'));
    openMenu('New name');
    choose('Delete');
    choose('Cancel');
    openMenu('New name');
    choose('Delete');
    choose('Delete canvas');
    await waitFor(() => expect(within(screen.getByRole('tree')).queryByText('New name')).toBeNull());
  });

  it('prevents self and descendant moves, includes hidden folders and dismisses on outside clicks', async () => {
    await createFolder('', 'Parent');
    await createFolder('Parent', 'Child');
    await createFolder('', 'Other folder');
    await mount();
    fireEvent.change(screen.getByPlaceholderText('Filter canvases...'), { target: { value: 'Parent' } });
    openMenu('Parent');
    choose('Move to');
    for (const name of ['Workspace', 'Parent', 'Parent/Child']) {
      expect((screen.getByRole('menuitem', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect((screen.getByRole('menuitem', { name: 'Other folder' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('saves the live note before archiving an open board during the autosave delay', async () => {
    const { canvas } = await createCanvas('', 'Active board');
    const note = createNodeByType('text', { x: 100, y: 90 }, []);
    await saveCanvas(canvas.path, { ...canvas.document, nodes: [note] }, canvas.assets);
    await mount();
    fireEvent.click(row('Active board'));
    const board = await screen.findByTestId('nodal-canvas-workspace');
    fireEvent.click(board.querySelector('.nodal-text-preview')!);
    const editor = board.querySelector('textarea')!;
    fireEvent.change(editor, { target: { value: 'Unsaved changes' } });
    fireEvent.blur(editor);
    openMenu('Active board');
    choose('Archive');
    await waitFor(() => expect(row('Active board').getAttribute('aria-description')).toBe('Archive/Active board.nodal'));
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    const saved = await openCanvas('Archive/Active board.nodal');
    expect(saved.document.nodes[0].data).toMatchObject({ body: 'Unsaved changes' });
    await expect(openCanvas(canvas.path)).rejects.toThrow();
  });

  it('preserves both canvases when the archive already has one with the same name', async () => {
    const a = await createCanvas('', 'Collision');
    const b = await createCanvas('Archive', 'Collision');
    await expect(moveEntry('Collision.nodal', 'Archive')).rejects.toThrow('already exists');
    for (const { canvas } of [a, b]) {
      expect((await openCanvas(canvas.path)).document.id).toBe(canvas.document.id);
    }
    expect((await getWorkspaceTree()).entries.some(entry => entry.name === 'Collision.nodal')).toBe(true);
  });
});
