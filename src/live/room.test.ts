import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeByType } from '../state/canvasStore';
import type { TextNode } from '../types/nodal';
import { EMPTY, SharedBoard } from './board';
import { Room, type Wire, type Notice } from './room';

const sessions: Room[] = [];
afterEach(() => {
  for (const r of sessions.splice(0)) r.close();
});
async function pair() {
  const handlers: ((event: Notice) => void)[] = [];
  const messages: string[] = [];
  const wire = (side: number): Wire => ({
    start: async (fn) => {
      handlers[side] = fn;
    },
    send: async (_, data) => {
      messages.push(data);
      handlers[1 - side]({ kind: 'message', data });
    },
    stop: () => {},
  });
  const note = createNodeByType('text', { x: 0, y: 0 }, []) as TextNode;
  note.data.body = 'test note';
  const image = createNodeByType('image', { x: 1, y: 1 }, [], {
    initialData: { assetId: 'photo' },
  });
  const photo = { mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + 'A'.repeat(210000) };
  const board = new SharedBoard({ ...EMPTY, nodes: [note, image], assets: { photo } });
  const host = new Room(
    board,
    { name: 'Ari', color: 'violet' },
    { title: 'Shared', path: 'LOCAL-ONLY.nodal', viewport: { x: 100, y: 30, zoom: 1 } },
    () => wire(0),
  );
  const guest = new Room(new SharedBoard(), { name: 'Lina', color: 'rose' }, undefined, () =>
    wire(1),
  );
  sessions.push(guest, host);
  const connect = async () => {
    guest.start('invite');
    handlers.forEach((fn, i) => fn({ kind: 'connected', data: 'peer' + i }));
    await vi.waitFor(
      () => expect([host.get().phase, guest.get().phase]).toEqual(['live', 'live']),
      { interval: 5 },
    );
  };
  host.start();
  await connect();
  return { handlers, connect, host, guest, messages, photo };
}
describe('Live session', () => {
  it('syncs chunked images, never sends a path, and keeps presence out of the file', async () => {
    const { guest, host, messages, photo } = await pair();
    expect(guest.guestCanvas?.assets.photo).toEqual(photo);
    expect(guest.guestCanvas?.document.title).toBe('Shared');
    expect(guest.get().peer?.name).toBe('Ari');
    expect(host.get().peer?.name).toBe('Lina');
    expect(messages.join('')).not.toContain('LOCAL-ONLY');
    expect(messages.filter((m) => JSON.parse(m).type === 'delta').length).toBeGreaterThan(3);
    const spy = vi.fn();
    host.listenCursor(spy);
    guest.cursor({ x: 3, y: -5 });
    guest.cursor({ x: 12, y: 69 });
    guest.setProfile({ name: 'Bea', color: 'teal' });
    await vi.waitFor(() => expect(spy).toHaveBeenLastCalledWith({ x: 12, y: 69 }));
    expect(host.get().peer?.name).toEqual('Bea');
    expect(new TextDecoder().decode(host.board.diff())).not.toContain('Bea');
    guest.cursor(null);
    await vi.waitFor(() => expect(spy).toHaveBeenLastCalledWith(null));
  });
  it('reconciles offline edits from both ends and acknowledges delivery on reconnect', async () => {
    const { guest, host, handlers, connect } = await pair();
    const stale = handlers[1];
    handlers.forEach((fn) => fn({ kind: 'disconnected', data: '' }));
    expect(guest.get().phase).toBe('offline');
    expect(host.get().phase).toBe('waiting');
    const change = (room: Room, body: string) => {
      const scene = room.board.read();
      const node = scene.nodes[0] as TextNode;
      room.board.write({
        ...scene,
        nodes: [{ ...node, data: { ...node.data, body } }, scene.nodes[1]],
      });
    };
    change(host, 'Shared test note');
    change(guest, 'test note 🌱');
    expect(guest.get().waitingForAck).toBe(true);
    await connect();
    stale({ kind: 'disconnected', data: '' });
    expect(guest.get().phase).toBe('live');
    expect(guest.get().waitingForAck).toBe(false);
    expect(host.board.read()).toEqual(guest.board.read());
    expect((host.board.read().nodes[0] as TextNode).data.body).toBe('Shared test note 🌱');
  });
  it('stops on invalid or replayed packets and preserves the visible board', async () => {
    const { guest, handlers } = await pair();
    const before = guest.board.read();
    handlers[1]({
      kind: 'message',
      data: JSON.stringify({ type: 'delta', part: 'AA==', seq: 1, last: true }),
    });
    expect(guest.get().phase).toBe('error');
    expect(guest.board.read()).toEqual(before);
    expect(guest.invalid).toBe(true);
  });
});
