import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeByType } from '../../../state/canvasStore';
import type { LoadedCanvas } from '../../../types/nodal';
import { Room } from '../../../live/room';
import { SharedBoard } from '../../../live/board';
import { CanvasWorkspace } from '../CanvasWorkspace';

vi.mock('../../../lib/ipc', () => ({ onAiLiveEvent: async () => () => {} }));

afterEach(cleanup);

function board(room?: Room) {
  const nodes = [80, 520].map(x => createNodeByType('text', { x, y: 75 }, []));
  const canvas: LoadedCanvas = {
    path: 'example.nodal', assets: {},
    document: {
      version: 1, id: 'example', title: 'Example', createdAt: '', updatedAt: '',
      grid: { visible: true, snap: false, size: 24 }, tags: [], nodes, edges: [],
      viewport: { x: 20, y: 10, zoom: 1.5 },
    },
  };
  render(<CanvasWorkspace room={room} canvas={canvas} theme="dark" onSave={vi.fn()} onOpenLightbox={vi.fn()} />);
  const root = screen.getByTestId('nodal-canvas-workspace');
  const selection = () => Array.from(root.querySelectorAll('.nodal-node-card.is-selected'), el => el.getAttribute('data-node-id'));
  const box = () => root.querySelector('.nodal-marquee-box');
  return { root, nodes, selection, box };
}

// JSDOM versions without PointerEvent still need mouse coordinates and an ID.
function pointer(target: Element | Window, type: string, x: number, y: number, button = 0, shiftKey = false) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button, shiftKey,
  });
  Object.defineProperty(event, 'pointerId', { value: 1 });
  fireEvent(target, event);
}

describe('Canvas gestures', () => {
  it('skips redundant shared drag samples and always commits the pointer-up position', () => {
    const room = new Room(new SharedBoard(), { name: 'Ivy', color: 'blue' });
    const { root, nodes } = board(room);
    const write = vi.spyOn(room.board, 'write');
    const header = root.querySelectorAll('.nodal-node-header')[0];
    pointer(header, 'pointerdown', 150, 135);
    write.mockClear();
    for (let x = 151; x < 300; x++) pointer(window, 'pointermove', x, 135);
    expect(write).not.toHaveBeenCalled();
    pointer(window, 'pointerup', 300, 135);
    expect(write).toHaveBeenCalledTimes(1);
    expect(room.board.read().nodes.find(n => n.id === nodes[0].id)?.x).toBe(nodes[0].x + 100);
    room.close();
  });

  it('box selects in either direction at a non-default zoom, adds with Shift and clears on a click', () => {
    const { root, nodes, selection, box } = board();
    pointer(root, 'pointerdown', 40, 40);
    pointer(window, 'pointermove', 220, 160);
    expect(box()).not.toBeNull();
    pointer(window, 'pointerup', 220, 160);
    expect(box()).toBeNull();
    expect(selection()).toEqual([nodes[0].id]);
    pointer(root, 'pointerdown', 990, 60, 0, true);
    pointer(window, 'pointerup', 780, 155);
    expect(selection()).toEqual(nodes.map(node => node.id));
    expect(root.dataset.viewportX).toBe('20.0');
    pointer(root, 'pointerdown', 30, 30);
    pointer(window, 'pointerup', 31, 32);
    expect(selection()).toEqual([]);
  });

  it('pans from a card with the middle button without moving the card or changing selection', () => {
    const { root, nodes, selection, box } = board();
    pointer(root, 'pointerdown', 25, 30);
    pointer(window, 'pointerup', 220, 180);
    const header = root.querySelectorAll('.nodal-node-header')[1];
    pointer(header, 'pointerdown', 840, 130, 1);
    pointer(window, 'pointermove', 760, 180, 1);
    expect(box()).toBeNull();
    pointer(window, 'pointerup', 720, 210, 1);
    expect(root.dataset.viewportX).toBe('-100.0');
    expect(root.dataset.viewportY).toBe('90.0');
    expect(root.dataset.viewportZoom).toBe('1.500');
    expect(selection()).toEqual([nodes[0].id]);
    expect(root.classList.contains('is-panning')).toBe(false);
  });

  it.each(['Escape', 'pointercancel', 'blur'])('discards an unfinished box on %s', reason => {
    const { root, nodes, selection, box } = board();
    pointer(root, 'pointerdown', 30, 30);
    pointer(window, 'pointerup', 220, 180);
    pointer(root, 'pointerdown', 770, 90);
    pointer(window, 'pointermove', 900, 290);
    expect(box()).not.toBeNull();
    if (reason === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
    else if (reason === 'blur') fireEvent.blur(window);
    else pointer(window, 'pointercancel', 900, 290);
    pointer(window, 'pointerup', 900, 290);
    expect(box()).toBeNull();
    expect(selection()).toEqual([nodes[0].id]);
  });
});
