import { describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../src/core/http';
import type { PointLayer } from '../src/core/types';
import { CHUNK, fetchAqiMatrix, HORIZON_HOURS, matrixHour, parseAqiMatrix, parsePlaces, parsePoint } from '../src/providers/openMeteo';
import { toLayer } from '../src/core/ground';
import { fetchOpenAq, parseOpenAq, parsePage } from '../src/providers/openaq';
import { parseSensors as readSensors } from '../src/providers/sensorCommunity';
import { parseStation, parseStations, splitBounds } from '../src/providers/waqi';
import sydneyRaw from './fixtures/sydney.json';
import waqiFeed from './fixtures/waqi-feed.json';
import sensorRow from './fixtures/sensor-ppd42.json';

const HOUR = 3_600_000;
const parseSensors = (body: unknown) => toLayer(readSensors(body));
/** Captured with 24 past hours; the app asks for 11. */
const sydney = { hourly: { ...sydneyRaw.hourly, time: sydneyRaw.hourly.time.slice(13), pm2_5: sydneyRaw.hourly.pm2_5.slice(13), pm10: sydneyRaw.hourly.pm10.slice(13), us_aqi_ozone: sydneyRaw.hourly.us_aqi_ozone.slice(13) } };
const decode = (l: PointLayer) => JSON.parse(new TextDecoder().decode(l.geojson)).features as { geometry: { coordinates: number[] }; properties: Record<string, any> }[];

describe('Open-Meteo', () => {
  const T = 1_798_293_600;
  /** `base + h` is the AQI wanted at hour h, carried by ozone; the 11 lead hours come first. */
  const loc = (base: number, t = T) => {
    const n = HORIZON_HOURS + 11;
    return { hourly: { time: Array.from({ length: n }, (_, h) => t + (h - 11) * 3600), pm2_5: Array<number | null>(n).fill(1), us_aqi_ozone: Array.from({ length: n }, (_, h): number | null => base + h - 11) } };
  };

  it('accepts one location (object) and several (array)', () => {
    expect(parseAqiMatrix(loc(10), 1).planes.us[0]).toBe(10);
    expect(parseAqiMatrix([loc(10), loc(50)], 2).planes.us[HORIZON_HOURS]).toBe(50);
  });
  it('rejects a short answer instead of shifting values onto the wrong cities', () => {
    expect(() => parseAqiMatrix([loc(1)], 2)).toThrow(/expected 2/);
  });
  it('marks nulls as missing, not zero', () => {
    const l = loc(10);
    l.hourly.us_aqi_ozone.fill(null);
    l.hourly.pm2_5.fill(null);
    expect(parseAqiMatrix(l, 1).planes.us[3]).toBe(-1);
  });
  it('knows which hour is current and when the forecast has run out', () => {
    const m = { start: T * 1000, hours: 13 };
    expect(matrixHour(m, T * 1000 + 59 * 60_000)).toBe(0);
    expect(matrixHour(m, T * 1000 + 12 * HOUR)).toBe(12);
    expect(matrixHour(m, T * 1000 + 13 * HOUR)).toBe(-1);
    expect(matrixHour(m, T * 1000 - 1)).toBe(-1);
  });
  it('keeps the good batches when one fails, and re-aligns a batch from the previous hour', async () => {
    const places = Array.from({ length: CHUNK * 2 + 1 }, (_, i) => ({ lat: 1, lon: i / 10 }));
    let n = 0;
    const fn = vi.fn(async () => {
      const i = n++;
      if (i === 0) return new Response(JSON.stringify(Array.from({ length: CHUNK }, () => loc(100, T - 3600))));
      if (i === 1) return new Response('{}', { status: 400 });
      return new Response(JSON.stringify(loc(7)));
    });
    const m = await fetchAqiMatrix(new HttpClient('t', { maxConcurrent: 1, capacity: 999, refillPerSec: 9 }, fn as any), places);
    expect(m.complete).toBe(false);
    expect(m.start).toBe(T * 1000);
    expect(m.planes.us[0]).toBe(101); // shifted one hour
    expect(m.planes.us[HORIZON_HOURS - 1]).toBe(-1); // hour it never had
    expect(m.planes.us[CHUNK * HORIZON_HOURS]).toBe(-1);
    expect(m.planes.us[CHUNK * 2 * HORIZON_HOURS]).toBe(7);
  });
  it('parses a point and tolerates missing pollutants', () => {
    const l = loc(60);
    const p = parsePoint({ utc_offset_seconds: 19800, current: { time: T, pm2_5: 98.7, ozone: null }, ...l }, { lat: 28.6, lon: 77.2 });
    expect(p).toMatchObject({ aqi: 60, utcOffsetSec: 19800, pollutants: { pm25: 98.7 }, hourly: { start: T * 1000 } });
    expect('o3' in p.pollutants).toBe(false);
  });
  it('reacts to a smoke plume hours before their 24-hour index does (Sydney, captured live)', () => {
    const h = sydneyRaw.hourly;
    const now = parseAqiMatrix(sydney, 1).planes.us;
    expect(sydneyRaw.hourly.us_aqi[24]).toBe(45);
    expect(now[0]).toBeGreaterThan(75);
    const peak = [...now].indexOf(Math.max(...now));
    const theirs = h.us_aqi.slice(24).indexOf(Math.max(...h.us_aqi));
    expect(theirs - peak).toBeGreaterThanOrEqual(5);
  });
  it('flags countries so the map can frame them', () => expect(parsePlaces({ results: [{ name: 'Australia', latitude: -25, longitude: 135, feature_code: 'PCLI', country: 'Australia' }] })[0]!.country).toBe(true));
  it('returns no places when `results` is absent', () => expect(parsePlaces({ generationtime_ms: 1 })).toEqual([]));
});

describe('Sensor.Community', () => {
  const row = (id: number, t: string, p2: string, p1 = '10', extra: object = {}) => ({
    timestamp: t, location: { latitude: '48.53', longitude: '9.2', indoor: 0, ...extra },
    sensor: { id, sensor_type: { name: 'SDS011' } },
    sensordatavalues: [{ value_type: 'P1', value: p1 }, { value_type: 'P2', value: p2 }],
  });
  const T = '2026-12-26 14:01:36';

  it('excludes the PPD42NS, which counts particles instead of weighing them (captured row)', () => expect(parseSensors([sensorRow]).count).toBe(0));
  it('reads zone-less timestamps as UTC', () => expect(parseSensors([row(1, T, '5')]).at).toBe(Date.UTC(2026, 11, 26, 14, 1, 36)));
  it('keeps only the newest sample per sensor, in any order', () => {
    const f = decode(parseSensors([row(1, '2026-12-26 14:03:00', '40'), row(1, T, '5'), row(2, T, '5')]));
    expect(f.map((x) => x.properties.f)).toEqual([40, 5]);
  });
  it('drops indoor, saturated, null-island and broken rows', () => {
    const bad = [row(1, T, '5', '5', { indoor: 1 }), row(2, T, '999.9', '1999.9'), row(3, T, '5', '5', { latitude: '0', longitude: '0' }), row(4, T, '', ''), row(5, 'x', '5'), null, 7, {}];
    expect(parseSensors(bad).count).toBe(0);
  });
  it('drops dead sensors that report exactly zero, seen live', () => expect(parseSensors([row(1, T, '0', '0')]).count).toBe(0));
  it('uses the worse of PM2.5 and PM10', () => expect(decode(parseSensors([row(1, T, '9', '200')]))[0]!.properties.a).toBeGreaterThan(100));
  it('refuses a non-array payload', () => expect(() => parseSensors({ error: 1 })).toThrow());
});

describe('WAQI', () => {
  const list = (data: unknown) => ({ status: 'ok', data });
  const st = (uid: number, aqi: string, lat = 1, lon = 2) => ({ uid, aqi, lat, lon, station: { name: 'S', time: '2026-12-26T21:00:00+08:00' } });

  it('takes time from `iso`: `v` is local time posing as an epoch (captured feed)', () => {
    const s = parseStation(waqiFeed);
    expect(s.at).toBe(Date.UTC(2026, 11, 26, 13));
    expect(s.at).not.toBe((waqiFeed as any).data.time.v * 1000);
    expect(s).toMatchObject({ uid: 1437, aqi: 68, dominant: 'pm25', subIndices: { pm25: 68, pm10: 39, no2: 14.7 } });
    expect(s.subIndices).not.toHaveProperty('h'); // humidity shares the same object
    expect(s.attributions.length).toBe(4);
  });
  it('detects errors sent with HTTP 200', () => {
    expect(() => parseStations([{ status: 'error', data: 'Invalid key' }])).toThrow(expect.objectContaining({ kind: 'auth' }));
    expect(() => parseStations([{ status: 'error', data: 'Over quota' }])).toThrow(expect.objectContaining({ kind: 'rate-limited' }));
  });
  it('skips stations without a reading and removes duplicates across split boxes', () => {
    expect(decode(parseStations([list([st(1, '68'), st(2, '-'), st(3, '')]), list([st(1, '68')])])).map((f) => f.properties.i)).toEqual([1]);
  });
  it('splits a box over the antimeridian', () => {
    const b = { south: -10, north: 10 };
    expect(splitBounds({ ...b, west: 170, east: 200 })).toEqual([{ ...b, west: 170, east: 180 }, { ...b, west: -180, east: -160 }]);
    expect(splitBounds({ ...b, west: 10, east: 20 })).toHaveLength(1);
    expect(splitBounds({ ...b, west: -300, east: 300 })).toEqual([{ ...b, west: -180, east: 180 }]);
  });
  it('never passes a script URL through to a link', () => {
    const s = parseStation(list({ attributions: [{ name: 'x', url: 'javascript:alert(1)' }], city: {}, iaqi: {}, time: {} }));
    expect(s.attributions[0]!.url).toBe('');
  });
});

describe('OpenAQ feed', () => {
  const NOW = Date.UTC(2026, 11, 27, 7, 45);
  const f = (location_id: number, value: number | null, o: Record<string, unknown> = {}) => ({
    attributes: { location_id, location: 'Pusa, Delhi - DPCC', lastUpdated: '2026-12-27T05:45:00Z', value, provider_name: 'CPCB', instrument_name: 'Government Monitor', ...o },
    geometry: { x: 77.15, y: 28.64 },
  });
  const pm25 = (...rows: unknown[]) => parseOpenAq({ pm25: rows, pm10: [] }, NOW);

  it('reads an Indian government monitor (values captured live)', () => {
    expect(pm25(f(1, 234))[0]).toMatchObject({ pm25: 234, on: { us: 318, in: 388, who: 999 }, official: true, network: 'CPCB', lat: 28.64, lon: 77.15, t: Date.UTC(2026, 11, 27, 5, 45) });
  });
  it('joins PM10 to the same station and uses the worse index', () => {
    const [p, ...rest] = parseOpenAq({ pm25: [f(1, 5)], pm10: [f(1, 300, { lastUpdated: '2026-12-27T04:45:00Z' })] }, NOW);
    expect(rest).toHaveLength(0);
    expect(p).toMatchObject({ pm25: 5, pm10: 300, t: Date.UTC(2026, 11, 27, 4, 45) });
    expect(p!.on.us).toBeGreaterThan(150);
  });
  it('drops stale, future, negative and error-code readings', () => {
    const bad = [f(1, 5, { lastUpdated: '2026-12-26T05:45:00Z' }), f(2, 5, { lastUpdated: '2026-12-27T12:00:00Z' }), f(3, -4), f(4, 985), f(5, null), f(6, 5, { lastUpdated: null }), null, {}];
    expect(pm25(...bad)).toEqual([]);
  });
  it('skips indoor AirGradients, and dead low-cost sensors, but keeps a true zero from a monitor', () => {
    const indoor = f(1, 9, { instrument_name: 'AirGradient ONE Generation 9 (I-9PSL-DE)' });
    const dead = f(2, 0, { instrument_name: 'Clarity Sensor' });
    const outdoor = f(3, 9, { instrument_name: 'AirGradient Open Air (O-1PS)' });
    expect(pm25(indoor, dead, outdoor, f(4, 0)).map((p) => [p.id, p.official])).toEqual([[3, false], [4, true]]);
  });
  it('detects ArcGIS errors sent with HTTP 200', () => expect(() => parsePage({ error: { code: 400, message: 'Cannot perform query' } })).toThrow(/Cannot perform/));
  it('pages by what the server returns, and survives without PM10', async () => {
    const recent = new Date(Date.now() - HOUR).toISOString();
    const offsets: string[] = [];
    const fn = vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.pathname.includes('/1/')) return new Response('{"error":{"message":"down"}}');
      const from = Number(u.searchParams.get('resultOffset'));
      offsets.push(String(from));
      const n = Math.min(1000, 2500 - from); // capped below the 5 000 we ask for
      return new Response(JSON.stringify({ features: Array.from({ length: n }, (_, i) => f(from + i, 10, { lastUpdated: recent })), exceededTransferLimit: from + n < 2500 }));
    });
    const points = await fetchOpenAq(new HttpClient('t', { maxConcurrent: 2, capacity: 99, refillPerSec: 9 }, fn as any));
    expect(offsets).toEqual(['0', '1000', '2000']);
    expect(points).toHaveLength(2500);
  });
});
