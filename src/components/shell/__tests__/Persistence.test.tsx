import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../App';
import * as ipc from '../../../lib/ipc';
import { createNodeByType } from '../../../state/canvasStore';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function editBoard(name: string) {
  const { canvas } = await ipc.createCanvas('', name);
  const note = createNodeByType('text', { x: 120, y: 90 }, []);
  await ipc.saveCanvas(canvas.path, { ...canvas.document, nodes: [note] }, canvas.assets);
  await act(async () => { render(<App />); });
  fireEvent.click(within(screen.getByRole('tree')).getByText(name));
  const board = await screen.findByTestId('nodal-canvas-workspace');
  fireEvent.click(board.querySelector('.nodal-text-preview')!);
  const editor = board.querySelector('textarea')!;
  fireEvent.change(editor, { target: { value: 'Save before leaving' } });
  fireEvent.blur(editor);
  return canvas.path;
}

const goHome = () => fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }));

describe('Canvas persistence', () => {
  it('saves before Home unmounts a canvas within the autosave delay', async () => {
    const path = await editBoard('First note');
    goHome();
    await waitFor(() => expect(screen.queryByTestId('nodal-canvas-workspace')).toBeNull());
    expect((await ipc.openCanvas(path)).document.nodes[0].data).toMatchObject({ body: 'Save before leaving' });
  });

  it('keeps failed saves on screen and allows retry without losing the edit', async () => {
    const path = await editBoard('Second note');
    vi.spyOn(ipc, 'saveCanvas').mockRejectedValueOnce(new Error('Disk full'));
    goHome();
    await screen.findByText('Save failed');
    expect(screen.getByText('Save before leaving')).toBeTruthy();
    expect(screen.queryByText('Canvas saved')).toBeNull();
    goHome();
    await waitFor(() => expect(screen.queryByTestId('nodal-canvas-workspace')).toBeNull());
    expect((await ipc.openCanvas(path)).document.nodes[0].data).toMatchObject({ body: 'Save before leaving' });
  });

  it('waits for unsaved changes when switching directly to another canvas', async () => {
    await ipc.createCanvas('', 'Destination');
    const path = await editBoard('Third note');
    fireEvent.click(within(screen.getByRole('tree')).getByText('Destination'));
    await waitFor(() => expect(screen.queryByText('Save before leaving')).toBeNull());
    expect((await ipc.openCanvas(path)).document.nodes[0].data).toMatchObject({ body: 'Save before leaving' });
  });
});

it('retains newer edits made while a write is in flight', async () => {
  const path = await editBoard('Slow storage');
  const write = ipc.saveCanvas;
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(ipc, 'saveCanvas').mockImplementationOnce(async (...args) => {
    await paused;
    return write(...args);
  });
  fireEvent.keyDown(window, { key: 's', ctrlKey: true });
  await waitFor(() => expect(ipc.saveCanvas).toHaveBeenCalled());
  const board = screen.getByTestId('nodal-canvas-workspace');
  fireEvent.click(board.querySelector('.nodal-text-preview')!);
  const editor = board.querySelector('textarea')!;
  fireEvent.change(editor, { target: { value: 'Newer revision' } });
  fireEvent.blur(editor);
  await act(async () => release());
  goHome();
  await waitFor(() => expect(screen.queryByTestId('nodal-canvas-workspace')).toBeNull());
  expect((await ipc.openCanvas(path)).document.nodes[0].data).toMatchObject({ body: 'Newer revision' });
});
