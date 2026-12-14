import { afterEach, describe, expect, it, vi } from 'vitest';
import { Outbox, SLICE } from './outbox';
import type { Packet } from './room';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Collaboration scheduling', () => {
  it.each([
    { interval: 22, expected: 6 },
    { interval: 180, expected: 2 },
    { interval: 1, expected: 10 },
  ])('bounds buffered media with $interval ms between credits', async ({ interval, expected }) => {
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const packets: Packet[] = [];
    const out = new Outbox(async (msg) => {
      packets.push(msg);
    }, vi.fn());
    out.streaming = true;
    out.update(new Uint8Array(50 * SLICE), true);
    const drain = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    await drain();
    expect(packets).toHaveLength(4);
    now = 100;
    for (let i = 0; i < 6; i++) {
      now += interval;
      out.credit();
      await drain();
    }
    expect(packets.length - 6).toBe(expected);
    out.control({ type: 'cursor', at: { x: 8, y: 1 } });
    out.control({ type: 'cursor', at: { x: 9, y: 2 } });
    await drain();
    expect(packets.at(-1)).toEqual({ type: 'cursor', at: { x: 9, y: 2 } });
    expect(packets.filter((p) => p.type === 'cursor')).toHaveLength(1);
    out.close();
  });
  it('does not let an old blocked send continue into a new connection', async () => {
    let resume: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const send = vi.fn(() => wait);
    const fail = vi.fn();
    const out = new Outbox(send, fail);
    out.streaming = true;
    out.update(new Uint8Array(10 * SLICE), true);
    await Promise.resolve();
    expect(send).toHaveBeenCalledTimes(1);
    out.control({ type: 'cursor', at: { x: 4, y: 5 } });
    out.close();
    resume!();
    await wait;
    expect(send).toHaveBeenCalledTimes(1);
    expect(fail).not.toHaveBeenCalled();
  });
});
