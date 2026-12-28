import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LruCache } from '../src/core/lru';
import { Disposer, Poller } from '../src/core/lifecycle';
import { WorkerClient, type WorkerLike } from '../src/worker/client';

class FakeWorker implements WorkerLike {
  sent: any[] = [];
  onmessage: any = null;
  onerror: any = null;
  terminate = vi.fn();
  postMessage(m: any) { this.sent.push(m); }
  reply(id: number, ok: unknown) { this.onmessage({ data: { id, ok } }); }
}
const rig = () => {
  const workers: FakeWorker[] = [];
  const client = new WorkerClient(() => (workers.push(new FakeWorker()), workers.at(-1)!));
  return { workers, client };
};

describe('WorkerClient', () => {
  it('matches answers that come back out of order', async () => {
    const { workers, client } = rig();
    const a = client.call('search', ['a']);
    const b = client.call('search', ['b']);
    workers[0]!.reply(2, 'B');
    workers[0]!.reply(1, 'A');
    expect([await a, await b]).toEqual(['A', 'B']);
    expect(client.pendingCount).toBe(0);
  });
  it('forwards cancellation and ignores the late answer', async () => {
    const { workers, client } = rig();
    const ctl = new AbortController();
    const p = client.call('search', ['a'], ctl.signal);
    ctl.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(workers[0]!.sent.at(-1)).toEqual({ cancel: 1 });
    expect(() => workers[0]!.reply(1, 'late')).not.toThrow();
    expect(client.pendingCount).toBe(0);
  });
  it('fails pending calls when the worker dies, then starts a new one', async () => {
    const { workers, client } = rig();
    const p = client.call('cities');
    workers[0]!.onerror({});
    await expect(p).rejects.toMatchObject({ kind: 'unavailable' });
    expect(workers[0]!.terminate).toHaveBeenCalled();
    const q = client.call('cities');
    workers[1]!.reply(2, 'ok');
    expect(await q).toBe('ok');
  });
  it('gives up on a crash loop', async () => {
    const { workers, client } = rig();
    for (let i = 0; i < 3; i++) {
      const p = client.call('cities');
      workers[i]!.onerror({});
      await p.catch(() => {});
    }
    await expect(client.call('cities')).rejects.toThrow(/keeps crashing/);
    expect(workers).toHaveLength(3);
  });
  it('dispose terminates the worker and settles every promise', async () => {
    const { workers, client } = rig();
    const p = client.call('cities');
    client.dispose();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
    expect(workers[0]!.terminate).toHaveBeenCalled();
    await expect(client.call('cities')).rejects.toMatchObject({ kind: 'aborted' });
  });
});

describe('timers and caches', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('LRU stays bounded, evicts the least used and expires', () => {
    const c = new LruCache<number>(2, 1000);
    c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
    expect([c.get('a'), c.get('b'), c.get('c'), c.size]).toEqual([1, undefined, 3, 2]);
    vi.advanceTimersByTime(1001);
    expect(c.get('a')).toBeUndefined();
  });
  it('Poller never overlaps, sleeps while paused and catches up once', async () => {
    let active = 0, peak = 0;
    const job = vi.fn(async () => { peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, 1500)); active--; });
    const p = new Poller(job, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(4000);
    expect(peak).toBe(1);
    p.setPaused(true);
    await vi.advanceTimersByTimeAsync(5000);
    const n = job.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job).toHaveBeenCalledTimes(n);
    p.setPaused(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(job).toHaveBeenCalledTimes(n + 1);
    p.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('Poller survives a job that throws', async () => {
    const job = vi.fn().mockRejectedValue(new Error('x'));
    const p = new Poller(job, 1000);
    p.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(job).toHaveBeenCalledTimes(3);
    p.stop();
  });
  it('Disposer runs once, in reverse, past a failing step', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const log: number[] = [];
    const d = new Disposer();
    d.add(() => log.push(1)); d.add(() => { throw new Error('x'); }); d.add(() => log.push(3));
    d.dispose(); d.dispose();
    expect(log).toEqual([3, 1]);
    d.add(() => log.push(9));
    expect(log).toEqual([3, 1, 9]);
  });
});
