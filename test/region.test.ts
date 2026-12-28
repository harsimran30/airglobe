import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import placesText from '../src/data/places.txt?raw';
import { measuredNear, STRIDE } from '../src/core/measured';
import { MAX_IN_VIEW, PlaceIndex } from '../src/core/places';
import { DataService } from '../src/worker/service';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 26, 14, 20);
const AUSTRALIA = { south: -44, north: -10, west: 112, east: 154 };
const SYDNEY = { south: -34.3, north: -33.4, west: 150.4, east: 151.5 };
const index = new PlaceIndex(placesText);

describe('places in view', () => {
  it('covers Australia at the zoom a phone shows it', () => {
    const au = index.pick(AUSTRALIA, 2.7).filter((p) => p.cc === 'AU').map((p) => p.name);
    expect(au.length).toBeGreaterThan(50);
    for (const city of ['Sydney', 'Melbourne', 'Brisbane', 'Perth', 'Adelaide', 'Canberra', 'Hobart', 'Darwin', 'Alice Springs']) expect(au).toContain(city);
  });
  it('shows smaller towns as you zoom in, within the box and the cap', () => {
    const nsw = { south: -37, north: -30, west: 147, east: 153.5 };
    const far = index.pick(nsw, 4);
    const near = index.pick(nsw, 7);
    expect(near.length).toBeGreaterThan(far.length);
    expect(near.map((p) => p.name)).toEqual(expect.arrayContaining(['Newcastle', 'Wollongong']));
    expect(near.length).toBeLessThanOrEqual(MAX_IN_VIEW);
    expect(near.every((p) => p.lat >= nsw.south && p.lat <= nsw.north && p.lon >= nsw.west && p.lon <= nsw.east)).toBe(true);
  });
  it('works across the antimeridian', () => {
    const cc = new Set(index.pick({ south: -25, north: -10, west: 175, east: 192 }, 5).map((p) => p.cc));
    expect(cc.has('FJ') && cc.has('WS')).toBe(true);
  });
});

describe('live readings', () => {
  const at = { lat: -33.87, lon: 151.2 };
  /** India's value is half the US one and WHO's double, so a mix-up would show. */
  const rows = (...r: number[][]) => Float64Array.from(r.flatMap((x) => [...x, x[2]! / 2, x[2]! * 2]));
  const none = { official: null, waqi: null, sensors: [] };
  it('prefers the nearest fresh station, whichever network has it', () => {
    const official = rows([-33.87, 151.35, 80, NOW, 1], [-33.87, 151.24, 40, NOW, 2], [-33.87, 151.2, 5, NOW - 5 * HOUR, 3]);
    expect(official.length % STRIDE).toBe(0);
    expect(measuredNear(at, { ...none, official }, NOW)).toEqual({ by: 'station', aqi: 40, on: { us: 40, in: 20, who: 80 }, km: 4, at: NOW });
    expect(measuredNear(at, { ...none, official, waqi: rows([-33.87, 151.21, 55, NOW, 9]) }, NOW)).toMatchObject({ aqi: 55, uid: 9 });
  });
  it('uses a reading up to 6 hours old, but only when nothing fresher is near', () => {
    const old = (h: number) => rows([-33.87, 151.2, 90, NOW - h * HOUR, 1]);
    expect(measuredNear(at, { ...none, official: old(5.5) }, NOW)).toMatchObject({ aqi: 90 });
    expect(measuredNear(at, { ...none, official: old(6.5) }, NOW)).toBeNull();
  });
  it('ignores stations in the next town', () => expect(measuredNear(at, { ...none, official: rows([-32.93, 151.78, 90, NOW, 1]) }, NOW)).toBeNull());
  it('needs three low-cost sensors, and takes the median', () => {
    const s = (aqi: number, id: number) => [-33.87, 151.2, aqi, NOW, id];
    expect(measuredNear(at, { ...none, sensors: [rows(s(500, 1), s(20, 2))] }, NOW)).toBeNull();
    expect(measuredNear(at, { ...none, sensors: [rows(s(500, 1)), null, rows(s(20, 2), s(30, 3))] }, NOW)).toMatchObject({ by: 'sensors', aqi: 30, count: 3 });
  });
});

describe('region()', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());
  const on = { stations: true, sensors: true };
  const model = (body?: (n: number) => Response) =>
    vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.host === 'api.waqi.info')
        return new Response(JSON.stringify({ status: 'ok', data: [{ uid: 9, lat: -33.87, lon: 151.21, aqi: '133', station: { name: 'S', time: new Date(NOW).toISOString() } }] }));
      const n = u.searchParams.get('latitude')!.split(',').length;
      if (body) return body(n);
      const start = Math.floor(Date.now() / HOUR) * 3600;
      const time = Array.from({ length: 24 }, (_, h) => start + (h - 11) * 3600);
      const row = { hourly: { time, pm2_5: time.map(() => 5) } };
      return new Response(JSON.stringify(n === 1 ? row : Array(n).fill(row)));
    });
  const service = (fn: unknown) => new DataService({ get: async () => undefined, set: async () => {} }, fn as typeof fetch);

  it('fetches only places it has not seen', async () => {
    const fn = model();
    const s = service(fn);
    const first = await s.region(AUSTRALIA, 3, on);
    expect(first.cities.length).toBeGreaterThan(50);
    await s.region(AUSTRALIA, 3, on);
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it('puts a station reading in place of the model, and drops it when the layer is off', async () => {
    const s = service(model());
    await s.stations(SYDNEY, 'token');
    const sydney = async (stations: boolean) => (await s.region(SYDNEY, 8, { stations, sensors: false })).cities.find((c) => c.name === 'Sydney')!;
    expect(await sydney(true)).toMatchObject({ aqi: 133, measured: { by: 'station', uid: 9 } });
    const off = await sydney(false);
    expect(off.measured).toBeUndefined();
    expect(off.aqi).toBeLessThan(50);
  });
  it('uses OpenAQ monitors with no token, refreshes them, and downloads each file only when due', async () => {
    let pm = 100;
    const calls = { openaq: 0, community: 0 };
    const base = model();
    const fn = vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.host.startsWith('data.sensor')) return calls.community++, new Response('[]');
      if (!u.host.startsWith('services9')) return base(url);
      calls.openaq++;
      const attributes = { location_id: 7, location: 'Anand Vihar', lastUpdated: new Date(Date.now()).toISOString(), value: pm, provider_name: 'CPCB', instrument_name: 'Government Monitor' };
      return new Response(JSON.stringify({ features: u.pathname.includes('/0/') ? [{ attributes, geometry: { x: 77.22, y: 28.65 } }] : [] }));
    });
    const s = service(fn);
    const delhi = async () => (await s.region({ south: 28, north: 29, west: 76.5, east: 78 }, 8, on)).cities.find((c) => c.measured)!;
    expect((await s.sensors(false)).count).toBe(1);
    expect(calls).toEqual({ openaq: 2, community: 0 });
    expect(await delhi()).toMatchObject({ cc: 'IN', aqi: 182, measured: { by: 'station' } });
    pm = 20;
    await s.sensors(true);
    expect(calls).toEqual({ openaq: 2, community: 1 }); // still inside the 10-minute window
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await s.sensors(false);
    expect(calls.openaq).toBe(4);
    expect((await delhi()).aqi).toBe(71);
  });
  it('answers for a place opened on its own, on either scale, from one shared download', async () => {
    let requests = 0;
    const base = model();
    const s = service(vi.fn(async (url: string) => {
      const u = new URL(url);
      if (!u.host.startsWith('services9')) return base(url);
      requests++;
      const attributes = { location_id: 7, location: 'Pusa', lastUpdated: new Date(NOW).toISOString(), value: 55, provider_name: 'CPCB', instrument_name: 'Government Monitor' };
      return new Response(JSON.stringify({ features: u.pathname.includes('/0/') ? [{ attributes, geometry: { x: 77.15, y: 28.64 } }] : [] }));
    }));
    const delhi = { lat: 28.65, lon: 77.2 };
    const [us, india, saved] = await Promise.all([s.nearby(delhi, 'us'), s.nearby(delhi, 'in'), s.now([delhi, { lat: 0, lon: 0 }], 'in')]);
    expect(us).toMatchObject({ live: { by: 'station', aqi: 149, km: 5 }, town: { cc: 'IN' } });
    expect(india.live!.aqi).toBe(92);
    expect(saved).toEqual([92, 8]); // measured where it can be, else the model's 5 µg/m³
    expect(requests).toBe(2); // PM2.5 and PM10 layers, once
  });
  it("shows no US-only reading on India's scale", async () => {
    const s = service(model());
    await s.stations(SYDNEY, 'token');
    const town = (await s.region(SYDNEY, 8, { ...on, scale: 'in' })).cities.find((c) => c.name === 'Sydney')!;
    expect(town).toMatchObject({ aqi: 8 });
    expect(town.measured).toBeUndefined();
  });
  it('answers at once from memory, and asks the model only for places without a reading', async () => {
    const base = model();
    const asked: number[] = [];
    const s = service(vi.fn(async (url: string) => {
      const u = new URL(url);
      if (!u.host.startsWith('services9')) {
        asked.push(u.searchParams.get('latitude')!.split(',').length);
        return base(url);
      }
      const attributes = { location_id: 7, location: 'Pusa', lastUpdated: new Date(NOW).toISOString(), value: 55, provider_name: 'CPCB', instrument_name: 'Government Monitor' };
      return new Response(JSON.stringify({ features: u.pathname.includes('/0/') ? [{ attributes, geometry: { x: 77.2, y: 28.65 } }] : [] }));
    }));
    const north = { south: 26, north: 31, west: 74, east: 80 };
    await s.sensors(false);
    const quick = await s.region(north, 6, { ...on, quick: true });
    expect(quick.cities.length).toBeGreaterThan(0);
    expect(quick.cities.every((c) => c.measured)).toBe(true);
    expect(asked).toEqual([]);
    const full = await s.region(north, 6, on);
    expect(asked.reduce((a, b) => a + b, 0)).toBe(quick.missing);
    expect(full).toMatchObject({ missing: 0 });
    expect(await s.region(north, 6, { ...on, quick: true })).toEqual(full);
  });
  it('reuses the world sample instead of asking for its cities again', async () => {
    const asked: number[] = [];
    const base = model();
    const s = service(vi.fn(async (url: string) => {
      asked.push(new URL(url).searchParams.get('latitude')!.split(',').length);
      return base(url);
    }));
    await s.cities();
    asked.length = 0;
    const quick = await s.region(AUSTRALIA, 3, { ...on, quick: true });
    expect(quick.cities.map((c) => c.name)).toContain('Sydney');
    await s.region(AUSTRALIA, 3, on);
    expect(asked.reduce((a, b) => a + b, 0)).toBe(quick.missing);
  });
  it('switches scale without asking the network again', async () => {
    const fn = model();
    const s = service(fn);
    const us = await s.region(AUSTRALIA, 3, { ...on, scale: 'us' });
    const india = await s.region(AUSTRALIA, 3, { ...on, scale: 'in' });
    const who = await s.region(AUSTRALIA, 3, { ...on, scale: 'who' });
    expect(fn).toHaveBeenCalledTimes(1);
    expect([us.cities[0]!.aqi, india.cities[0]!.aqi, who.cities[0]!.aqi]).toEqual([28, 8, 33]);
  });
  it('keeps one network when the other is down, and says which', async () => {
    const s = service(vi.fn(async (url: string) => {
      if (url.includes('services9')) return new Response('{}', { status: 404 });
      return new Response(JSON.stringify([{ timestamp: '2026-12-26 14:15:00', location: { latitude: '50', longitude: '9', indoor: 0 }, sensor: { id: 1, sensor_type: { name: 'SDS011' } }, sensordatavalues: [{ value_type: 'P2', value: '8' }] }]));
    }));
    const layer = await s.sensors(true);
    expect(layer.count).toBe(1);
    expect(layer.failed).toEqual([expect.stringContaining('OpenAQ')]);
    await expect(s.sensors(false)).rejects.toMatchObject({ provider: 'OpenAQ' });
  });
  it('still shows live cities when the model is down', async () => {
    const s = service(model(() => new Response('{}', { status: 400 })));
    await s.stations(SYDNEY, 'token');
    const r = await s.region(SYDNEY, 8, on);
    expect(r.cities.map((c) => c.name)).toContain('Sydney');
    expect(r.missing).toBeGreaterThan(0);
  });
});
