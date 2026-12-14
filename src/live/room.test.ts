import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeByType } from '../state/canvasStore';
import type { TextNode } from '../types/nodal';
import { EMPTY, SharedBoard } from './board';
import { Room, type Wire, type Notice } from './room';

const sessions: Room[] = [];
afterEach(() => {
  for (const r of sessions.splice(0)) r.close();
});
function changeNote(room: Room, body: string) {
  const scene = room.board.read();
  const [note, ...rest] = scene.nodes;
  room.board.write({
    ...scene,
    nodes: [{ ...note, data: { ...note.data, body } } as TextNode, ...rest],
  });
}
function addPhoto(room: Room) {
  const scene = room.board.read();
  const image = createNodeByType('image', { x: 9, y: 7 }, [], {
    initialData: { assetId: 'newPhoto' },
  });
  const newPhoto = {
    mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,' + 'BAAA'.repeat(64000),
  };
  room.board.write({
    ...scene,
    nodes: [...scene.nodes, image],
    assets: { ...scene.assets, newPhoto },
  });
  return newPhoto;
}
async function pair(
  intercept: (side: number, data: string) => string | undefined = (_, data) => data,
) {
  const handlers: ((event: Notice) => void)[] = [];
  const messages: string[] = [];
  const wire = (side: number): Wire => ({
    start: async (fn) => {
      handlers[side] = fn;
    },
    send: async (_, data) => {
      messages.push(data);
      const delivered = intercept(side, data);
      if (delivered) handlers[1 - side]({ kind: 'message', data: delivered });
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
    changeNote(host, 'Shared test note');
    changeNote(guest, 'test note 🌱');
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
  it('keeps the latest move and delivers a burst in a single remote repaint', async () => {
    const { host, guest, messages } = await pair();
    const scene = host.board.read();
    const changes = vi.fn();
    guest.board.onChange = changes;
    messages.length = 0;
    for (let x = 1; x <= 120; x++)
      host.board.write({ ...scene, nodes: [{ ...scene.nodes[0], x }, scene.nodes[1]] });
    expect(host.get().waitingForAck).toBe(true);
    await vi.waitFor(() => expect(guest.board.read().nodes[0].x).toBe(120));
    expect(changes).toHaveBeenCalledTimes(1);
    expect(messages.filter((m) => JSON.parse(m).type === 'delta')).toHaveLength(1);
    expect(host.get().waitingForAck).toBe(false);
  });
  it('shows measured round trip only for current, compatible peers', async () => {
    const { host, guest, handlers } = await pair();
    await vi.waitFor(() => expect(host.getLatency()).toEqual(expect.any(Number)));
    expect(guest.getLatency()).toEqual(expect.any(Number));
    handlers[0]({ kind: 'disconnected', data: '' });
    expect(host.getLatency()).toBeNull();
  });

  it('lets both people edit while media is stalled, then verifies the entire image', async () => {
    const held: string[] = [];
    let paused = false;
    const { host, guest, handlers, messages } = await pair((side, data) => {
      if (paused && side === 1 && JSON.parse(data).type === 'credit') {
        held.push(data);
        return;
      }
      return data;
    });
    paused = true;
    messages.length = 0;
    const photo = addPhoto(host);
    await vi.waitFor(() => expect(held.length).toBe(4));
    const cursor = vi.fn();
    guest.listenCursor(cursor);
    host.cursor({ x: 10, y: 15 });
    host.cursor({ x: 70, y: 20 });
    changeNote(host, 'A test note');
    changeNote(guest, 'test note B');
    await vi.waitFor(() => {
      expect(cursor).toHaveBeenLastCalledWith({ x: 70, y: 20 });
      for (const room of [host, guest])
        expect((room.board.read().nodes[0] as TextNode).data.body).toBe('A test note B');
    });
    expect(guest.board.read().assets.newPhoto).toBeUndefined();
    expect(messages.filter((s) => JSON.parse(s).media)).toHaveLength(4);
    expect(host.get().waitingForAck).toBe(true);
    paused = false;
    for (const data of held) handlers[0]({ kind: 'message', data });
    await vi.waitFor(() => expect(host.get().waitingForAck).toBe(false));
    expect(guest.board.read().assets.newPhoto).toEqual(photo);
    expect(host.board.read()).toEqual(guest.board.read());
  });

  it('discards partial transfers on disconnect and recovers from state vectors', async () => {
    let paused = false;
    const { host, guest, handlers, connect, messages } = await pair((side, data) =>
      paused && side === 0 && JSON.parse(data).type === 'credit' ? undefined : data,
    );
    paused = true;
    const photo = addPhoto(guest);
    await vi.waitFor(() => expect(messages.some((s) => JSON.parse(s).media)).toBe(true));
    handlers.forEach((fn) => fn({ kind: 'disconnected', data: '' }));
    changeNote(host, 'Edited offline');
    paused = false;
    await connect();
    await vi.waitFor(() => expect(guest.get().waitingForAck).toBe(false));
    expect(host.board.read().assets.newPhoto).toEqual(photo);
    expect(host.board.read()).toEqual(guest.board.read());
    expect((guest.board.read().nodes[0] as TextNode).data.body).toBe('Edited offline');
  });

  it('keeps the original packet format when a peer does not advertise streaming', async () => {
    const { guest, host, messages } = await pair((_, data) => {
      const msg = JSON.parse(data);
      delete msg.streaming;
      return JSON.stringify(msg);
    });
    const photo = addPhoto(host);
    await vi.waitFor(() => expect(host.get().waitingForAck).toBe(false));
    expect(guest.board.read().assets.newPhoto).toEqual(photo);
    expect(host.getLatency()).toBeNull();
    for (const message of messages) {
      const msg = JSON.parse(message);
      expect(['hello', 'delta', 'ack']).toContain(msg.type);
      expect(msg.media).toBeUndefined();
      expect(msg.paced).toBeUndefined();
    }
  });

  it('undoes and redoes a large image as one action without losing the underlying data', async () => {
    const { host, guest } = await pair();
    const before = guest.board.read();
    const photo = addPhoto(guest);
    guest.board.undo();
    await vi.waitFor(() => expect(guest.get().waitingForAck).toBe(false));
    expect(host.board.read()).toEqual(before);
    expect(guest.board.read()).toEqual(before);
    guest.board.redo();
    await vi.waitFor(() => expect(guest.get().waitingForAck).toBe(false));
    expect(host.board.read().assets.newPhoto).toEqual(photo);
    expect(host.board.read()).toEqual(guest.board.read());
  });
});
