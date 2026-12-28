import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Lane } from '../src/core/lane';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('Lane', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('never exceeds its concurrency cap', async () => {
    const lane = new Lane({ maxConcurrent: 2, capacity: 100, refillPerSec: 1 });
    const gates = Array.from({ length: 5 }, deferred);
    let running = 0, peak = 0;
    const all = gates.map((g) => lane.run(async () => { peak = Math.max(peak, ++running); await g.promise; running--; }));
    for (const g of gates) { g.resolve(); await vi.advanceTimersByTimeAsync(0); }
    await Promise.all(all);
    expect(peak).toBe(2);
    expect(lane.stats).toEqual({ active: 0, queued: 0 });
  });

  it('spends weighted tokens and waits for the refill', async () => {
    const lane = new Lane({ maxConcurrent: 9, capacity: 100, refillPerSec: 10 });
    const done: string[] = [];
    void lane.run(async () => void done.push('a'), { cost: 80 });
    void lane.run(async () => void done.push('b'), { cost: 40 });
    await vi.advanceTimersByTimeAsync(1_900);
    expect(done).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toEqual(['a', 'b']);
  });

  it('lets a user action overtake queued background work', async () => {
    const lane = new Lane({ maxConcurrent: 1, capacity: 100, refillPerSec: 1 });
    const gate = deferred();
    const order: string[] = [];
    void lane.run(() => gate.promise);
    void lane.run(async () => void order.push('background'));
    void lane.run(async () => void order.push('user'), { priority: 2 });
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['user', 'background']);
  });

  it('drops an aborted job without running it or leaking its slot', async () => {
    const lane = new Lane({ maxConcurrent: 1, capacity: 100, refillPerSec: 1 });
    const gate = deferred();
    void lane.run(() => gate.promise);
    const ctl = new AbortController();
    const work = vi.fn(async () => {});
    const p = lane.run(work, { signal: ctl.signal });
    ctl.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(work).not.toHaveBeenCalled();
    expect(lane.stats).toEqual({ active: 0, queued: 0 });
  });

  it('rejects everything queued on dispose and leaves no timer behind', async () => {
    const lane = new Lane({ maxConcurrent: 1, capacity: 1, refillPerSec: 0.001 });
    await lane.run(async () => {});
    const p = lane.run(async () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    lane.dispose();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
