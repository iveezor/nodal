import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNodeByType } from '../state/canvasStore';
import type { TextNode } from '../types/nodal';
import {
  FriendBook,
  friendLink,
  parseFriendCode,
  projectFileName,
  type FriendEvent,
  type Transport,
} from './friends';
import { Room } from './room';
import { SharedBoard, EMPTY } from './board';
import { restoreBoard } from './projectStore';

const ids = ['a'.repeat(64), 'b'.repeat(64)];
const me = { name: 'Ivy', color: 'blue' } as const;
const them = { name: 'Zoe', color: 'rose' } as const;
const left = { path: 'C:\\private\\Board.nodal', docId: 'local-doc-a' };
const right = { path: '/private/Other.nodal', docId: 'local-doc-b' };
const note = createNodeByType('text', { x: 1, y: 2 }, [], {
  initialData: { body: 'common text' },
}) as TextNode;
const initial = { ...EMPTY, nodes: [note] };
const close: (() => void)[] = [];
afterEach(() => {
  for (const fn of close.splice(0)) fn();
});
function setup() {
  const storage = [0, 1].map(() => {
    let value: string | null = null;
    return {
      getItem: () => value,
      setItem: (_: string, v: string) => {
        value = v;
      },
    };
  });
  let link = 'first';
  const events: ((event: FriendEvent) => void)[] = [];
  const messages: string[] = [];
  const cache = new Map<string, Uint8Array>();
  const transport = (i: number): Transport => ({
    start: async (fn) => {
      events[i] = fn;
    },
    stop: async () => {},
    connect: async () => {},
    disconnect: async () => {},
    send: async (_, key, data) => {
      messages.push(data);
      events[1 - i]({ peer: ids[i], kind: 'message', link: key, data });
    },
  });
  const make = (i: number) => {
    const book = new FriendBook(
      ids[i],
      i ? them : me,
      vi.fn(),
      transport(i),
      storage[i],
      async (id) => cache.get(id)!,
    );
    close.push(() => book.close());
    return book;
  };
  const connect = async (a: FriendBook, b: FriendBook) => {
    await a.start();
    await b.start();
    events.forEach((fn, i) => fn({ kind: 'up', peer: ids[1 - i], link, data: '' }));
  };
  const disconnect = () => {
    events.forEach((fn, i) => fn({ kind: 'down', peer: ids[1 - i], link, data: '' }));
    link = crypto.randomUUID();
  };
  async function friends() {
    const a = make(0),
      b = make(1);
    a.request(friendLink(ids[1]));
    await connect(a, b);
    await vi.waitFor(() => expect(b.pending).toBe(1), { interval: 5 });
    expect(a.connected(ids[1])).toBe(false);
    b.accept(ids[0]);
    await vi.waitFor(() => expect(a.connected(ids[1]) && b.connected(ids[0])).toBe(true), {
      interval: 5,
    });
    return { a, b };
  }
  const open = (book: FriendBook, board: SharedBoard, index = 0) => {
    const p = book.projects[index];
    const room = new Room(
      board,
      book.self === ids[0] ? me : them,
      { title: 'Project', path: p.path!, viewport: { x: 0, y: 0, zoom: 1 } },
      () => book.wire(p, board),
      p,
    );
    close.push(() => room.close());
    room.start();
    return room;
  };
  return { make, connect, friends, disconnect, messages, cache, open, events };
}
const body = (board: SharedBoard) => (board.read().nodes[0] as TextNode).data.body;
describe('Local friends and persistent projects', () => {
  it('rejects self, duplicate requests and malformed codes', () => {
    const { make } = setup();
    const book = make(0);
    expect(parseFriendCode('  ' + friendLink(ids[1]) + ' ')).toBe(ids[1]);
    expect(() => book.request(ids[0])).toThrow(/own/);
    expect(() => book.request('nodal://join/v1/secret')).toThrow();
    book.request(ids[1]);
    expect(() => book.request(ids[1])).toThrow(/already/);
    expect(() => book.invite(ids[1], 'Private', left, crypto.randomUUID())).toThrow();
  });
  it('keeps local paths and unaccepted board data off the wire and supports several projects', async () => {
    const { friends, messages } = setup();
    const { a, b } = await friends();
    const first = crypto.randomUUID(),
      second = crypto.randomUUID();
    a.invite(ids[1], 'Board', left, first);
    a.invite(ids[1], 'Project 2', { path: 'another.nodal', docId: 'second' }, second);
    await vi.waitFor(() => expect(b.pending).toBe(2), { interval: 5 });
    expect(b.projects.every((p) => !p.path && !p.docId)).toBe(true);
    expect(messages.join('')).not.toMatch(/private|local-doc|common text|"sync"|"snapshot"/);
    b.leave(second);
    b.join(first, right);
    await vi.waitFor(() => expect(a.projects).toHaveLength(1), { interval: 5 });
    expect(a.match(left.path, 'replacement')).toBeUndefined();
    a.relocate('C:\\private', 'C:\\moved');
    expect(a.match('C:\\moved\\Board.nodal', left.docId)?.id).toBe(first);
    a.relocate('C:\\moved', null);
    await vi.waitFor(() => expect(b.projects).toHaveLength(0), { interval: 5 });
  });
  it('rejoins after both restart and merges edits to the same note made independently', async () => {
    const { friends, make, connect, disconnect, open, cache } = setup();
    const { a, b } = await friends();
    const id = crypto.randomUUID();
    const board = new SharedBoard(initial);
    cache.set(id, board.diff());
    a.invite(ids[1], 'Board', left, id);
    const ra = open(a, board);
    await vi.waitFor(() => expect(b.pending).toBe(1), { interval: 5 });
    b.join(id, right);
    const rb = open(b, new SharedBoard());
    await vi.waitFor(() => expect(rb.get().phase).toBe('live'), { interval: 5 });
    expect(body(rb.board)).toBe('common text');
    const x = ra.board.diff(),
      y = rb.board.diff();
    disconnect();
    ra.close();
    rb.close();
    a.close();
    b.close();
    const anew = make(0),
      bnew = make(1);
    const edit = (bytes: Uint8Array, body: string) =>
      restoreBoard(bytes, { ...EMPTY, nodes: [{ ...note, data: { ...note.data, body } }] });
    const one = open(anew, edit(x, 'My common text'));
    const two = open(bnew, edit(y, 'common text 🌱'));
    await connect(anew, bnew);
    await vi.waitFor(() => expect(one.get().phase).toBe('live'), { interval: 5 });
    expect(body(one.board)).toBe('My common text 🌱');
    expect(body(two.board)).toBe(body(one.board));
    expect(two.get().peer?.name).toBe('Ivy');
  });
  it('can fetch a saved project when only one editor has the board open', async () => {
    const { friends, cache, open } = setup();
    const { a, b } = await friends();
    const id = crypto.randomUUID();
    const board = new SharedBoard(initial);
    cache.set(id, board.diff());
    a.invite(ids[1], 'Board', left, id);
    await vi.waitFor(() => expect(b.pending).toBe(1), { interval: 5 });
    b.join(id, right);
    const room = open(b, new SharedBoard());
    await vi.waitFor(() => expect(room.board.read().nodes.length).toBe(1), { interval: 5 });
    expect(body(room.board)).toBe('common text');
    expect(room.get().phase).toBe('waiting');
    a.remove(ids[1]);
    await vi.waitFor(() => expect(b.projects).toHaveLength(0), { interval: 5 });
    expect(body(room.board)).toBe('common text');
  });
  it('paces saved images while the other editor is away, then resumes live sync', async () => {
    const { friends, cache, open, messages } = setup();
    const { a, b } = await friends();
    const id = crypto.randomUUID();
    const image = createNodeByType('image', { x: 4, y: 3 }, [], {
      initialData: { assetId: 'pic' },
    });
    const pic = { mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + 'BAAA'.repeat(88000) };
    const board = new SharedBoard({ ...initial, nodes: [note, image], assets: { pic } });
    cache.set(id, board.diff());
    a.invite(ids[1], 'Board', left, id);
    await vi.waitFor(() => expect(b.pending).toBe(1), { interval: 5 });
    b.join(id, right);
    const room = open(b, new SharedBoard());
    await vi.waitFor(() => expect(room.board.read().nodes).toHaveLength(2));
    expect(room.board.read().assets.pic).toEqual(pic);
    const frames = messages
      .map((m) => JSON.parse(m).kind)
      .filter((k) => k === 'snapshot' || k === 'next');
    expect(frames).toEqual([
      'snapshot',
      'next',
      'snapshot',
      'next',
      'snapshot',
      'next',
      'snapshot',
    ]);
    const host = open(a, board);
    await vi.waitFor(() => expect(host.get().phase).toBe('live'));
    expect(room.board.read()).toEqual(board.read());
  });

  it('never exposes a project after an unsolicited message from another device', async () => {
    const { make, events, messages } = setup();
    const a = make(0);
    await a.start();
    const peer = ids[1],
      link = 'unknown';
    events[0]({ kind: 'up', peer, link, data: '' });
    const data = JSON.stringify({
      kind: 'friends',
      profile: them,
      projects: [{ id: crypto.randomUUID(), title: 'Secret', owner: true, removed: false }],
    });
    events[0]({ kind: 'message', peer, link, data });
    expect(a.people).toEqual([]);
    expect(a.projects).toEqual([]);
    expect(messages).toEqual([]);
  });

  it('makes portable workspace names for project titles from other operating systems', () => {
    expect(projectFileName('..')).toBe('Shared canvas');
    expect(projectFileName('CON.txt')).toBe('_CON.txt');
    expect(projectFileName(' ..dragon:name/party\\zone. ')).toBe('dragon_name_party_zone');
    expect(projectFileName('🎨'.repeat(200))).toBe('🎨'.repeat(56));
  });
  it('does not upload unchanged images again after closing and reopening a file', () => {
    const image = createNodeByType('image', { x: 0, y: 0 }, []);
    if (image.type !== 'image') throw Error();
    image.data.assetId = 'rock';
    const scene = {
      nodes: [image],
      edges: [],
      assets: {
        rock: { mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + 'AAAA'.repeat(30000) },
      },
    };
    const first = new SharedBoard(scene);
    const copy = restoreBoard(first.diff(), JSON.parse(JSON.stringify(scene)));
    expect(copy.diff(first.vector()).length).toBeLessThan(32);
    expect(copy.read()).toEqual(scene);
    copy.destroy();
    first.destroy();
  });
  it('stays paused after restart and can reconnect without another invite', async () => {
    const { friends, disconnect, make, connect } = setup();
    const { a, b } = await friends();
    await a.pause();
    disconnect();
    a.close();
    const again = make(0);
    expect(again.paused).toBe(true);
    expect(again.connected(ids[1])).toBe(false);
    expect(again.people[0]?.state).toBe('friend');
    await connect(again, b);
    await vi.waitFor(() => expect(again.connected(ids[1])).toBe(true), { interval: 5 });
    expect(again.paused).toBe(false);
  });
  it('keeps two simultaneous projects separate while each editor has a different file open', async () => {
    const { friends, cache, open, messages } = setup();
    const { a, b } = await friends();
    const x = crypto.randomUUID(),
      y = crypto.randomUUID();
    const first = new SharedBoard(initial);
    const second = new SharedBoard({
      ...EMPTY,
      nodes: [{ ...note, data: { ...note.data, body: 'Another project' } }],
    });
    cache.set(x, first.diff());
    cache.set(y, second.diff());
    a.invite(ids[1], 'Board', left, x);
    a.invite(ids[1], 'Second', { path: 'second.nodal', docId: 'two' }, y);
    await vi.waitFor(() => expect(b.pending).toBe(2), { interval: 5 });
    b.join(x, right);
    b.join(y, { path: 'also.nodal', docId: 'other' });
    const ra = open(a, first, 0),
      rb = open(b, new SharedBoard(), 1);
    await vi.waitFor(() => expect(rb.board.read().nodes.length).toBe(1), { interval: 5 });
    expect(body(rb.board)).toBe('Another project');
    expect(body(ra.board)).toBe('common text');
    expect(messages.some((m) => JSON.parse(m).kind === 'sync')).toBe(false);
    rb.close();
    const joined = open(b, new SharedBoard(), 0);
    await vi.waitFor(() => expect(joined.get().phase).toBe('live'), { interval: 5 });
    expect(body(joined.board)).toBe('common text');
    second.destroy();
  });
});
