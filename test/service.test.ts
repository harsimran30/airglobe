import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import cityRows from '../src/data/cities.json';
import { DataService, type Store } from '../src/worker/service';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 26, 14, 20);

const memory = (): Store & { map: Map<string, unknown> } => {
  const map = new Map<string, unknown>();
  return { map, get: async (k) => map.get(k), set: async (k, v) => void map.set(k, v) };
};
const api = (o: { failFrom?: number } = {}) => {
  let calls = 0;
  return vi.fn(async (url: string) => {
    if (++calls > (o.failFrom ?? Infinity)) return new Response('{}', { status: 400 });
    const n = new URL(url).searchParams.get('latitude')!.split(',').length;
    const start = Math.floor(Date.now() / HOUR) * 3600;
    const lead = Number(new URL(url).searchParams.get('past_hours'));
    const series = (f: (h: number) => number) => Array.from({ length: lead + 13 }, (_, i) => f(i - lead));
    const row = { current: { time: start }, hourly: { time: series((h) => start + h * 3600), pm2_5: series(() => 1), us_aqi_ozone: series((h) => 20 + h) } };
    return new Response(JSON.stringify(n === 1 ? row : Array(n).fill(row)));
  });
};
const flush = async <T>(p: Promise<T>) => (await vi.advanceTimersByTimeAsync(120_000), p);

describe('DataService', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  it('moves to the next hour from the stored forecast, without a request', async () => {
    const fn = api();
    const s = new DataService(memory(), fn as any);
    expect((await flush(s.cities())).cities[0]!.aqi).toBe(20);
    const calls = fn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    const later = await flush(s.cities());
    expect(later.cities[0]!.aqi).toBe(22);
    expect(later.at).toBe(Date.UTC(2026, 11, 26, 16));
    expect(fn).toHaveBeenCalledTimes(calls);
  });

  it('spends under a fifth of the free daily quota when left open all day', async () => {
    const fn = api();
    const s = new DataService(memory(), fn as any);
    for (let i = 0; i < 144; i++) (await flush(s.cities()), await vi.advanceTimersByTimeAsync(8 * 60_000));
    const locations = fn.mock.calls.reduce((n, [u]) => n + new URL(u).searchParams.get('latitude')!.split(',').length, 0);
    expect(locations).toBeLessThanOrEqual(2250);
  });

  it('shares one load between concurrent callers', async () => {
    const fn = api();
    const s = new DataService(memory(), fn as any);
    await flush(Promise.all([s.cities(), s.cities(), s.cities()]));
    expect(fn).toHaveBeenCalledTimes(Math.ceil(cityRows.length / 100));
  });

  it('starts from disk after a reload', async () => {
    const store = memory();
    await flush(new DataService(store, api() as any).cities());
    const fn = api();
    expect((await flush(new DataService(store, fn as any).cities())).cities.length).toBe(cityRows.length);
    expect(fn).not.toHaveBeenCalled();
  });

  it('shows a partial load, never stores it, and retries it soon', async () => {
    const store = memory();
    const fn = api({ failFrom: 3 });
    const s = new DataService(store, fn as any);
    expect((await flush(s.cities())).missing).toBeGreaterThan(0);
    expect(store.map.size).toBe(0);
    const calls = fn.mock.calls.length;
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await flush(s.cities());
    expect(fn.mock.calls.length).toBeGreaterThan(calls);
  });

  it('does not hammer the API when the device clock is wrong', async () => {
    const fn = vi.fn(async (url: string) => {
      const res = await api()(url);
      return new Response((await res.text()).replaceAll(/17\d{8}/g, (t) => String(+t - 3 * 86_400)));
    });
    const s = new DataService(memory(), fn as any);
    for (let i = 0; i < 6; i++) await flush(s.cities());
    expect(fn).toHaveBeenCalledTimes(Math.ceil(cityRows.length / 100));
  });

  it('caches point lookups by model cell', async () => {
    const fn = api();
    const s = new DataService(memory(), fn as any);
    await flush(s.point({ lat: 48.201, lon: 16.37 }));
    await flush(s.point({ lat: 48.21, lon: 16.36 }));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('ignores a corrupt or outdated store', async () => {
    const store: Store = { get: async () => ({ values: 'junk' }), set: async () => {} };
    expect((await flush(new DataService(store, api() as any).cities())).cities.length).toBe(cityRows.length);
  });
});
