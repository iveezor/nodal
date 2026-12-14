import { Channel, invoke } from '@tauri-apps/api/core';
import { z } from 'zod';
import type { Project } from './friends';
import type { LoadedCanvas, ViewportState } from '../types/nodal';
import { SharedBoard } from './board';
import { CHUNK, MAX_SYNC, SLICE, Outbox, encode } from './outbox';
import { profileSchema, type Profile } from './schema';

export { CHUNK, MAX_SYNC, encode };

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
    streaming: z.boolean().optional(),
    profile: profileSchema,
    vector: z.string(),
    title: z.string().max(512),
    viewport: z.object({ x: coord, y: coord, zoom: z.number().min(0.001).max(100) }),
  }),
  z.object({ type: z.literal('cursor'), at: z.object({ x: coord, y: coord }).nullable() }),
  z.object({ type: z.literal('profile'), profile: profileSchema }),
  z.object({
    type: z.literal('delta'),
    media: z.literal(true).optional(),
    paced: z.literal(true).optional(),
    part: z.string().max(131072),
    last: z.boolean(),
    seq: z.number().int().positive(),
  }),
  z.object({
    type: z.literal('ack'),
    seq: z.number().int().positive(),
    media: z.literal(true).optional(),
  }),
  z.object({ type: z.literal('credit') }),
  z.object({ type: z.literal('ping'), id: z.number().int().positive() }),
  z.object({ type: z.literal('pong'), id: z.number().int().positive() }),
]);
export type Packet = z.infer<typeof packet>;
export function decode(encoded: string) {
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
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
      this.chunks.length >= MAX_SYNC / SLICE
    )
      throw Error('Invalid transfer');
    if (last && !this.chunks.length) {
      this.length = 0;
      return chunk;
    }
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
  private media = new Transfer();
  private mediaSeq = 0;
  private dirty = false;
  private receivedHello = false;
  private outgoing?: Outbox;
  private latency: number | 'slow' | null = null;
  private latencyListeners = new Set<() => void>();
  private pingTimer?: number;
  private probe?: { id: number; start: number };
  private pingId = 0;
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
    this.board.onUpdate = (update, media) => {
      this.dirty = true;
      if (this.peer && this.receivedHello) this.sendUpdate(update, media);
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
    this.media = new Transfer();
    this.mediaSeq = 0;
    this.lastCursor = 0;
    this.incomingSeq = 0;
    this.incoming = new Transfer();
    this.outgoing?.close();
    this.outgoing = undefined;
    window.clearInterval(this.pingTimer);
    this.probe = undefined;
    this.setLatency(null);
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
          this.outgoing = new Outbox(
            (msg) => wire.send(data, JSON.stringify(msg)),
            (reason) => this.fail(reason),
          );
          this.set({ phase: 'syncing' });
          this.watchSync();
          this.send({
            type: 'hello',
            streaming: true,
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
  getLatency = () => this.latency;
  subscribeLatency = (fn: () => void) => {
    this.latencyListeners.add(fn);
    return () => {
      this.latencyListeners.delete(fn);
    };
  };
  private setLatency(value: number | 'slow' | null) {
    if (this.latency === value) return;
    this.latency = value;
    this.latencyListeners.forEach((fn) => fn());
  }
  private ping = () => {
    if (this.probe) {
      this.setLatency('slow');
      if (performance.now() - this.probe.start < 9000) return;
    }
    this.probe = { id: ++this.pingId, start: performance.now() };
    this.send({ type: 'ping', id: this.probe.id });
  };
  private send(msg: Packet) {
    this.outgoing?.control(msg);
  }
  private sendUpdate(bytes: Uint8Array, media = false) {
    if (!this.status.waitingForAck) this.set({ waitingForAck: true });
    this.outgoing?.update(bytes, media);
  }
  private receive(msg: Packet) {
    if (!this.peer || !this.outgoing) return;
    if (msg.type === 'hello') {
      if (this.receivedHello) throw Error();
      this.receivedHello = true;
      // v0.3.12 and earlier ignore extra hello fields but reject new packet types.
      this.outgoing.streaming = !!msg.streaming;
      this.initialTitle = msg.title;
      this.initialView = msg.viewport;
      this.set({ peer: msg.profile });
      this.sendUpdate(this.board.diff(decode(msg.vector)));
      return;
    }
    if (!this.receivedHello) throw Error();
    if (msg.type === 'credit') return this.outgoing.credit();
    if (msg.type === 'ping' && this.outgoing.streaming)
      return this.send({ type: 'pong', id: msg.id });
    if (msg.type === 'pong' && this.probe?.id === msg.id) {
      this.setLatency(Math.max(1, Math.round(performance.now() - this.probe.start)));
      this.probe = undefined;
      return;
    }
    if (msg.type === 'profile') this.set({ peer: msg.profile });
    if (msg.type === 'cursor') this.cursors.forEach((fn) => fn(msg.at));
    if (msg.type === 'ack') {
      if (this.outgoing.acknowledge(msg.seq, !!msg.media)) {
        this.dirty = false;
        this.set({ waitingForAck: false });
      }
    }
    if (msg.type !== 'delta') return;
    if ((msg.media || msg.paced) && !this.outgoing.streaming) throw Error();
    if (msg.media && !this.incomingSeq) throw Error();
    if (msg.seq !== (msg.media ? this.mediaSeq : this.incomingSeq) + 1 || !msg.part) throw Error();
    const bytes = (msg.media ? this.media : this.incoming).append(msg.part, msg.last);
    if (msg.paced) this.send({ type: 'credit' });
    if (this.status.phase === 'syncing') this.watchSync();
    if (!bytes) return;
    if (msg.media) this.mediaSeq = msg.seq;
    else this.incomingSeq = msg.seq;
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
    this.send({ type: 'ack', seq: msg.seq, media: msg.media });
    if (this.status.phase !== 'live') {
      this.set({ phase: 'live' });
      if (this.outgoing.streaming) {
        this.ping();
        this.pingTimer = window.setInterval(this.ping, 3000);
      }
    }
  }
  setProfile(profile: Profile) {
    this.profile = profile;
    if (this.receivedHello) this.send({ type: 'profile', profile });
  }
  cursor(at: Point | null) {
    if (this.status.phase !== 'live') return;
    this.latestCursor = at;
    const remaining = 20 - (performance.now() - this.lastCursor);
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
