import { mergeUpdates } from 'yjs';
import type { Packet } from './room';

export const MAX_SYNC = 64 * 1024 * 1024;
export const CHUNK = 96 * 1024;
export const SLICE = 16 * 1024;
// Estimate the bandwidth-delay product from one burst of acknowledgements.
// One credit covers one fixed-size slice. A slow uplink needs a short queue,
// while distant peers need enough outstanding bytes to fill a round trip.
class MediaWindow {
  private pending: number[] = [];
  private fastest = Infinity;
  private last?: number;
  private intervals: number[] = [];
  private limit = 4;
  get full() {
    return this.pending.length >= this.limit;
  }
  sent() {
    this.pending.push(performance.now());
  }
  credit() {
    const sent = this.pending.shift();
    if (sent === undefined) throw Error('Unexpected credit');
    if (!this.pending.length) {
      this.last = undefined;
      this.intervals = [];
      this.fastest = Infinity;
      this.limit = 4;
      return;
    }
    const now = performance.now();
    this.fastest = Math.min(this.fastest, now - sent);
    if (this.last !== undefined) this.intervals.push(now - this.last);
    this.last = now;
    if (this.intervals.length === 3) {
      const median = this.intervals.sort((a, b) => a - b)[1];
      this.limit = Math.max(2, Math.min(10, Math.ceil(this.fastest / Math.max(1, median))));
      this.intervals = [];
    }
  }
}

export function encode(bytes: Uint8Array) {
  let result = '';
  for (let i = 0; i < bytes.length; i += 8192)
    result += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(result);
}

type Delta = { bytes: Uint8Array; offset: number; seq: number };
class Stream {
  queue: Delta[] = [];
  seq = 0;
  ack = 0;
  sent = 0;
  push(bytes: Uint8Array) {
    this.queue.push({ bytes, offset: 0, seq: ++this.seq });
  }
}

// One scheduler per connection. Never enqueue a whole file in Tauri/QUIC:
// waiting for the receiver's credits bounds how far media can get ahead of input.
export class Outbox {
  streaming = false;
  private priority: Packet[] = [];
  private sentCursor = false;
  private cursor?: Extract<Packet, { type: 'cursor' }>;
  private edits = new Stream();
  private media = new Stream();
  private window = new MediaWindow();
  private batch: Uint8Array[] = [];
  private batchSize = 0;
  private lastBatch = -Infinity;
  private timer?: number;
  private busy = false;
  private stopped = false;
  constructor(
    private send: (msg: Packet) => Promise<void>,
    private fail: (reason: string) => void,
  ) {}

  control(msg: Packet) {
    if (msg.type === 'cursor') this.cursor = msg;
    else this.priority.push(msg);
    this.kick();
  }
  update(bytes: Uint8Array, media = false) {
    if (bytes.length > MAX_SYNC) {
      this.fail('This board is too large for live sync. Reduce embedded images and retry.');
      return;
    }
    if (media || bytes.length > SLICE || !this.edits.seq) {
      this.flush();
      (this.streaming && media ? this.media : this.edits).push(bytes);
      this.kick();
      return;
    }
    // Merge every operation (including text insertions and deletes), but only
    // decode, validate and paint once per frame on the other device.
    this.batch.push(bytes);
    this.batchSize += bytes.length;
    if (this.batchSize >= SLICE) this.flush();
    else
      this.timer ??= window.setTimeout(
        () => this.flush(),
        Math.max(0, 14 - (performance.now() - this.lastBatch)),
      );
  }
  private flush() {
    window.clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.batch.length) return;
    this.lastBatch = performance.now();
    this.edits.push(this.batch.length === 1 ? this.batch[0] : mergeUpdates(this.batch));
    this.batch = [];
    this.batchSize = 0;
    this.kick();
  }
  acknowledge(seq: number, media: boolean) {
    const stream = media ? this.media : this.edits;
    if (seq > stream.sent || seq !== stream.ack + 1) throw Error('Unexpected acknowledgement');
    stream.ack = seq;
    return (
      this.batch.length === 0 &&
      this.edits.ack === this.edits.seq &&
      this.media.ack === this.media.seq
    );
  }
  credit() {
    this.window.credit();
    this.kick();
  }
  private next(): Packet | undefined {
    if (this.priority.length) return this.priority.shift();
    const stream = this.edits.queue.length ? this.edits : this.media;
    const delta = stream.queue[0];
    const size = this.streaming ? SLICE : CHUNK;
    const paced = this.streaming && delta && delta.bytes.length > size;
    const blocked = !delta || (paced && this.window.full);
    // Alternate on a very slow wire so continuous motion never starves edits.
    if (this.cursor && (!this.sentCursor || blocked)) {
      this.sentCursor = true;
      const cursor = this.cursor;
      this.cursor = undefined;
      return cursor;
    }
    if (blocked) return;
    this.sentCursor = false;
    if (paced) this.window.sent();
    const part = encode(delta.bytes.subarray(delta.offset, delta.offset + size));
    delta.offset += size;
    const last = delta.offset >= delta.bytes.length;
    if (last) {
      stream.sent = delta.seq;
      stream.queue.shift();
    }
    return {
      type: 'delta',
      part,
      last,
      seq: delta.seq,
      media: stream === this.media || undefined,
      paced: paced || undefined,
    };
  }
  private kick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    queueMicrotask(() => void this.drain());
  }
  private async drain() {
    try {
      while (!this.stopped) {
        const msg = this.next();
        if (!msg) break;
        await this.send(msg);
      }
    } catch {
      if (!this.stopped) this.fail('Connection lost. Your canvas is still open.');
    } finally {
      this.busy = false;
    }
  }
  close() {
    this.stopped = true;
    window.clearTimeout(this.timer);
  }
}
