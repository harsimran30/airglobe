import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../src/core/http';

const json = (body: unknown, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const client = (fn: any) => new HttpClient('Test', { maxConcurrent: 5, capacity: 1000, refillPerSec: 100 }, fn);
/** Settle a promise under fake timers and return its value or error. */
const settle = async (p: Promise<unknown>) => {
  const r = p.then((v) => v, (e) => e);
  await vi.runAllTimersAsync();
  return r as Promise<any>;
};
const hang = (_: string, { signal }: RequestInit) => new Promise((_, no) => signal!.addEventListener('abort', () => no(signal!.reason)));

describe('HttpClient', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => (vi.useRealTimers(), vi.restoreAllMocks()));

  it('retries server errors, then succeeds', async () => {
    const fn = vi.fn().mockResolvedValueOnce(json({}, 503)).mockRejectedValueOnce(new TypeError('reset')).mockResolvedValueOnce(json({ ok: 1 }));
    expect(await settle(client(fn).getJson('u'))).toEqual({ ok: 1 });
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it.each([[400, 'bad-response'], [401, 'auth'], [404, 'bad-response']])('does not retry %d', async (status, kind) => {
    const fn = vi.fn(async () => json({ error: true, reason: 'nope' }, status));
    expect(await settle(client(fn).getJson('u'))).toMatchObject({ kind });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits out Retry-After on 429 before any other request to that provider', async () => {
    const at: number[] = [];
    const t0 = Date.now();
    const fn = vi.fn(async () => (at.push(Date.now() - t0), at.length === 1 ? json({}, 429, { 'retry-after': '7' }) : json(1)));
    expect(await settle(client(fn).getJson('u'))).toBe(1);
    expect(at[1]).toBeGreaterThanOrEqual(7000);
  });

  it('turns HTML error pages into a clean error', async () => {
    expect(await settle(client(async () => new Response('<html>')).getJson('u'))).toMatchObject({ kind: 'bad-response' });
  });

  it('cancels an in-flight request and does not retry it', async () => {
    const fn = vi.fn(hang);
    const ctl = new AbortController();
    const p = client(fn).getJson('u', { signal: ctl.signal });
    await vi.advanceTimersByTimeAsync(1);
    ctl.abort();
    expect(await settle(p)).toMatchObject({ kind: 'aborted' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('opens the breaker after repeated failures, then recovers', async () => {
    let up = false;
    const fn = vi.fn(async () => (up ? json('fine') : json({}, 500)));
    const c = client(fn);
    await settle(c.getJson('u'));
    await settle(c.getJson('u'));
    const calls = fn.mock.calls.length;
    expect(await settle(c.getJson('u'))).toMatchObject({ kind: 'unavailable' });
    expect(fn).toHaveBeenCalledTimes(calls);
    up = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await settle(c.getJson('u'))).toBe('fine');
  });

  it('dispose aborts what is in flight', async () => {
    const c = client(vi.fn(hang));
    const p = c.getJson('u');
    c.dispose();
    expect(await settle(p)).toMatchObject({ kind: 'aborted' });
  });
});

it('reports a timeout as a timeout', async () => {
  // Real clock: AbortSignal.timeout is not faked.
  await expect(client(hang).getJson('u', { timeoutMs: 20, retries: 0 })).rejects.toMatchObject({ kind: 'timeout' });
});
