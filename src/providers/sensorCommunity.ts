import { pmIndex } from '../core/aqi';
import { ApiError } from '../core/errors';
import type { GroundPoint } from '../core/ground';
import { isObj, num, str, validLatLon } from '../core/guards';
import type { GetOptions, HttpClient } from '../core/http';

/** Sensor.Community: citizen-run low-cost sensors, last 5 minutes, ~4.4 MB of JSON. No key. */
const URL_DUST = 'https://data.sensor.community/static/v2/data.dust.min.json';
const NAME = 'Sensor.Community';

export const SENSOR_LIMITS = { maxConcurrent: 1, capacity: 4, refillPerSec: 1 / 30 };

/** Optical counters whose P1/P2 are particle counts per volume, not µg/m³. */
const COUNTS_PARTICLES = new Set(['PPD42NS']);
/** The SDS011 family reports 999.9 / 1999.9 when saturated or faulty. */
const PM25_MAX = 999;
const PM10_MAX = 1999;

const inRange = (v: number | null, max: number) => (v != null && v >= 0 && v < max ? v : null);

/** Timestamps are UTC but carry no zone, so Date would read them as local time. */
const utc = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);

interface Reading {
  lat: number;
  lon: number;
  t: number;
  pm25: number | null;
  pm10: number | null;
}

export function parseSensors(body: unknown): GroundPoint[] {
  if (!Array.isArray(body)) throw new ApiError('bad-response', `${NAME}: expected an array`, NAME);
  // The window holds about two samples per sensor; keep the newest.
  const latest = new Map<number, Reading>();
  for (const row of body) {
    if (!isObj(row) || !isObj(row.location) || !isObj(row.sensor) || !Array.isArray(row.sensordatavalues)) continue;
    const type = isObj(row.sensor.sensor_type) ? str(row.sensor.sensor_type.name) : '';
    const id = num(row.sensor.id);
    const lat = num(row.location.latitude);
    const lon = num(row.location.longitude);
    const t = utc(str(row.timestamp));
    if (id == null || Number.isNaN(t) || COUNTS_PARTICLES.has(type) || num(row.location.indoor) === 1 || !validLatLon(lat, lon)) continue;
    if ((latest.get(id)?.t ?? 0) >= t) continue;
    let pm25: number | null = null;
    let pm10: number | null = null;
    for (const v of row.sensordatavalues) {
      if (!isObj(v)) continue;
      if (v.value_type === 'P2') pm25 = inRange(num(v.value), PM25_MAX);
      else if (v.value_type === 'P1') pm10 = inRange(num(v.value), PM10_MAX);
    }
    // Outdoor air is never exactly 0 µg/m³: a pair of zeros is a dead sensor, not clean air.
    if (!pm25 && !pm10) continue;
    latest.set(id, { lat: lat!, lon: lon!, t, pm25, pm10 });
  }
  return [...latest].map(([id, r]) => ({
    id,
    lat: r.lat,
    lon: r.lon,
    aqi: pmIndex('us', r.pm25, r.pm10)!,
    india: pmIndex('in', r.pm25, r.pm10)!,
    t: r.t,
    pm25: r.pm25,
    pm10: r.pm10,
    official: false,
    name: '',
    network: NAME,
  }));
}

export async function fetchSensors(http: HttpClient, o: GetOptions = {}): Promise<GroundPoint[]> {
  return parseSensors(await http.getJson(URL_DUST, { timeoutMs: 45_000, retries: 1, ...o }));
}
