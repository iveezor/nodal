import { Channel, invoke } from '@tauri-apps/api/core';
import { z } from 'zod';
import type { Project } from './friends';
import type { LoadedCanvas, ViewportState } from '../types/nodal';
import { SharedBoard } from './board';
import { profileSchema, type Profile } from './schema';

type Phase = 'connecting' | 'waiting' | 'syncing' | 'live' | 'offline' | 'error';
interface Status {
  phase: Phase;
  peer?: Profile;
  error?: string;
  waitingForAck: boolean;
}
export type Notice = {
  kind: 'connected' | 'invite' | 'message' | 'disconnected' | 'error';
  data: string;
};
export type Point = { x: number; y: number };
const coord = z.number().min(-1e8).max(1e8);
const packet = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    profile: profileSchema,
    vector: z.string(),
    title: z.string().max(512),
    viewport: z.object({ x: coord, y: coord, zoom: z.number().min(0.001).max(100) }),
  }),
  z.object({ type: z.literal('cursor'), at: z.object({ x: coord, y: coord }).nullable() }),
  z.object({ type: z.literal('profile'), profile: profileSchema }),
  z.object({
    type: z.literal('delta'),
    part: z.string().max(131072),
    last: z.boolean(),
    seq: z.number().int().positive(),
  }),
  z.object({ type: z.literal('ack'), seq: z.number().int().positive() }),
]);
type Packet = z.infer<typeof packet>;
export const MAX_SYNC = 64 * 1024 * 1024;
export const CHUNK = 96 * 1024;
export function encode(bytes: Uint8Array) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}
export function decode(encoded: string) {
  return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
}

export class Transfer {
  private chunks: Uint8Array[] = [];
  private length = 0;
  append(part: string, last: boolean) {
    const chunk = decode(part);
    if (
      !chunk.length ||
      chunk.length > CHUNK ||
      (this.length += chunk.length) > MAX_SYNC ||
      this.chunks.length > 800
    )
      throw Error('Invalid transfer');
    this.chunks.push(chunk);
    if (!last) return;
    const bytes = new Uint8Array(this.length);
    let offset = 0;
    for (const c of this.chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    this.chunks = [];
    this.length = 0;
    return bytes;
  }
}

export interface Wire {
  start: (notice: (value: Notice) => void, invite: string | null) => Promise<void>;
  send: (peer: string, data: string) => Promise<void>;
  stop: () => Promise<void> | void;
}
function nativeWire(): Wire {
  const id = crypto.randomUUID();
  return {
    start(onmessage, invite) {
      const events = new Channel<Notice>(onmessage);
      return invoke('live_start', { id, invite, events });
    },
    send: (peer, data) => invoke('live_send', { id, peer, data }),
    stop: () => invoke<void>('live_stop', { id }).catch(() => {}),
  };
}
export interface Host {
  path: string;
  title: string;
  viewport: ViewportState;
}
export class Room {
  private listeners = new Set<() => void>();
  private wire?: Wire;
  private peer = '';
  private incoming = new Transfer();
  private incomingSeq = 0;
  private seq = 0;
  private lastAck = 0;
  private dirty = false;
  private receivedHello = false;
  private outgoing = Promise.resolve();
  private lastCursor = 0;
  private cursorTimer?: number;
  private latestCursor: Point | null = null;
  invalid = false;
  private timeout?: number;
  private active = true;
  private initialTitle = '';
  private initialView: ViewportState = { x: 0, y: 0, zoom: 1 };
  private status: Status = { phase: 'connecting', waitingForAck: false };
  private cursors = new Set<(p: Point | null) => void>();
  guestCanvas?: LoadedCanvas;
  link = '';
  constructor(
    readonly board: SharedBoard,
    private profile: Profile,
    readonly host?: Host,
    private createWire: () => Wire = nativeWire,
    readonly project?: Project,
  ) {
    this.board.onUpdate = (update) => {
      this.dirty = true;
      if (this.peer && this.receivedHello) this.sendUpdate(update);
      else if (!this.host && !this.status.waitingForAck) this.set({ waitingForAck: true });
    };
  }
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  get = () => this.status;
  getView = () => this.guestCanvas;
  private set(next: Partial<Status>) {
    this.status = { ...this.status, ...next };
    this.listeners.forEach((l) => l());
  }
  private reset() {
    window.clearTimeout(this.cursorTimer);
    this.cursorTimer = undefined;
    this.latestCursor = null;
    this.peer = '';
    this.receivedHello = false;
    this.lastAck = this.seq = 0;
    this.incomingSeq = 0;
    this.incoming = new Transfer();
    this.outgoing = Promise.resolve();
    window.clearTimeout(this.timeout);
    this.cursors.forEach((fn) => fn(null));
  }
  private fail(error: string) {
    this.wire?.stop();
    this.wire = undefined;
    this.reset();
    this.set({ phase: 'error', peer: undefined, error, waitingForAck: this.dirty });
  }
  start(invite = '') {
    if (!this.active || this.invalid || (!this.host && !invite)) return;
    this.wire?.stop();
    this.reset();
    this.link = invite;
    this.set({ phase: 'connecting', error: undefined, peer: undefined });
    const wire = (this.wire = this.createWire());
    wire
      .start(({ kind, data }) => {
        if (!this.active || this.wire !== wire) return;
        if (kind === 'invite') {
          this.link = data;
          this.set({ phase: 'waiting' });
        } else if (kind === 'connected') {
          this.reset();
          this.peer = data;
          this.set({ phase: 'syncing' });
          this.watchSync();
          this.send({
            type: 'hello',
            profile: this.profile,
            vector: encode(this.board.vector()),
            title: this.project ? '' : (this.host?.title.slice(0, 512) ?? ''),
            viewport: (!this.project && this.host?.viewport) || { x: 0, y: 0, zoom: 1 },
          });
        } else if (kind === 'message') {
          try {
            this.receive(packet.parse(JSON.parse(data)));
          } catch {
            // Never reconnect with unverified CRDT history. The UI holds the last good scene.
            this.invalid = true;
            this.fail(
              'Could not verify shared canvas data. Sharing stopped. Leave this session to start again.',
            );
          }
        } else if (kind === 'disconnected') {
          this.reset();
          this.set({
            phase: this.host ? 'waiting' : 'offline',
            peer: undefined,
            waitingForAck: this.dirty,
          });
        } else if (kind === 'error') this.fail(data);
      }, invite || null)
      .catch((err) => {
        if (this.wire === wire) this.fail(String(err));
      });
  }
  private watchSync() {
    window.clearTimeout(this.timeout);
    this.timeout = window.setTimeout(
      () => this.fail('Sync timed out. Reconnect to try again.'),
      45000,
    );
  }
  private send(msg: Packet) {
    const wire = this.wire;
    const peer = this.peer;
    if (!wire || !peer) return;
    this.outgoing = this.outgoing
      .then(async () => {
        if (this.wire === wire && this.peer === peer) await wire.send(peer, JSON.stringify(msg));
      })
      .catch(() => {
        if (this.wire === wire && this.peer === peer)
          this.fail('Connection lost. Your canvas is still open.');
      });
  }
  private sendUpdate(bytes: Uint8Array) {
    if (bytes.length > MAX_SYNC)
      return this.fail('This board is too large for live sync. Reduce embedded images and retry.');
    const seq = ++this.seq;
    if (!this.status.waitingForAck) this.set({ waitingForAck: true });
    for (let i = 0; i < bytes.length; i += CHUNK)
      this.send({
        type: 'delta',
        seq,
        part: encode(bytes.subarray(i, i + CHUNK)),
        last: i + CHUNK >= bytes.length,
      });
  }
  private receive(msg: Packet) {
    if (!this.peer) return;
    if (msg.type === 'hello') {
      if (this.receivedHello) throw Error();
      this.receivedHello = true;
      this.initialTitle = msg.title;
      this.initialView = msg.viewport;
      this.set({ peer: msg.profile });
      this.sendUpdate(this.board.diff(decode(msg.vector)));
      return;
    }
    if (!this.receivedHello) throw Error();
    if (msg.type === 'profile') this.set({ peer: msg.profile });
    if (msg.type === 'cursor') this.cursors.forEach((fn) => fn(msg.at));
    if (msg.type === 'ack') {
      if (msg.seq > this.seq || msg.seq <= this.lastAck) throw Error();
      this.lastAck = msg.seq;
      if (this.lastAck === this.seq) {
        this.dirty = false;
        this.set({ waitingForAck: false });
      }
    }
    if (msg.type !== 'delta') return;
    if (msg.seq !== this.incomingSeq + 1 || !msg.part) throw Error();
    const bytes = this.incoming.append(msg.part, msg.last);
    if (this.status.phase === 'syncing') this.watchSync();
    if (!bytes) return;
    this.incomingSeq = msg.seq;
    this.board.receive(bytes);
    if (this.guestCanvas && !this.board.onChange) {
      // A second update can arrive while React mounts the initial guest view.
      const scene = this.board.read();
      this.guestCanvas.assets = scene.assets;
      this.guestCanvas.document.nodes = scene.nodes;
      this.guestCanvas.document.edges = scene.edges;
    }
    if (!this.host && !this.guestCanvas) {
      const scene = this.board.read();
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      this.guestCanvas = {
        path: 'live-' + id + '.nodal',
        assets: scene.assets,
        document: {
          id,
          title: this.initialTitle || 'Shared canvas',
          version: 1,
          createdAt: now,
          updatedAt: now,
          tags: [],
          grid: { visible: true, snap: false, size: 24 },
          viewport: this.initialView,
          nodes: scene.nodes,
          edges: scene.edges,
        },
      };
    }
    window.clearTimeout(this.timeout);
    if (this.status.phase !== 'live') this.set({ phase: 'live' });
    this.send({ type: 'ack', seq: msg.seq });
  }
  setProfile(profile: Profile) {
    this.profile = profile;
    if (this.receivedHello) this.send({ type: 'profile', profile });
  }
  cursor(at: Point | null) {
    if (this.status.phase !== 'live') return;
    this.latestCursor = at;
    const remaining = 32 - (performance.now() - this.lastCursor);
    if (at && remaining > 0) {
      this.cursorTimer ??= window.setTimeout(() => this.flushCursor(), remaining);
    } else this.flushCursor();
  }
  private flushCursor() {
    window.clearTimeout(this.cursorTimer);
    this.cursorTimer = undefined;
    this.lastCursor = performance.now();
    this.send({ type: 'cursor', at: this.latestCursor });
  }
  listenCursor(fn: (at: Point | null) => void) {
    this.cursors.add(fn);
    return () => {
      this.cursors.delete(fn);
    };
  }
  close() {
    if (!this.active) return;
    this.active = false;
    const stopping = this.wire?.stop();
    this.wire = undefined;
    this.reset();
    this.board.destroy();
    return stopping;
  }
}
