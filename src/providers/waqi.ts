import { ApiError } from '../core/errors';
import { PointLayerWriter } from '../core/geojson';
import { httpUrl, isObj, num, str, validLatLon } from '../core/guards';
import type { GetOptions, HttpClient } from '../core/http';
import type { Bounds, ParsedLayer, PollutantKey, StationDetail } from '../core/types';

/**
 * World Air Quality Index project: official stations. Needs a free personal token.
 * Its terms forbid redistributing cached data, so nothing from here is written to disk.
 */
const BASE = 'https://api.waqi.info';
const NAME = 'WAQI';

/** Their published quota pages disagree (1 000/s and 1 000/min); this honours the stricter one. */
export const WAQI_LIMITS = { maxConcurrent: 4, capacity: 60, refillPerSec: 15 };

/** Failures arrive as HTTP 200 with `status: "error"`. */
export function unwrap(body: unknown): unknown {
  if (!isObj(body)) throw new ApiError('bad-response', `${NAME}: not an object`, NAME);
  if (body.status === 'ok') return body.data;
  const reason = str(body.data) || str(body.message) || 'unknown error';
  if (/key|token/i.test(reason)) throw new ApiError('auth', `${NAME}: ${reason}`, NAME);
  if (/quota|limit/i.test(reason)) throw new ApiError('rate-limited', `${NAME}: ${reason}`, NAME);
  throw new ApiError('bad-response', `${NAME}: ${reason}`, NAME);
}

/** Splits a box that crosses the antimeridian, which the API can't express. */
export function splitBounds(b: Bounds): Bounds[] {
  if (b.east - b.west >= 360) return [{ ...b, west: -180, east: 180 }];
  const wrap = (x: number) => ((((x + 180) % 360) + 360) % 360) - 180;
  const west = wrap(b.west);
  const east = b.east === 180 ? 180 : wrap(b.east);
  return west <= east ? [{ ...b, west, east }] : [{ ...b, west, east: 180 }, { ...b, west: -180, east }];
}

export function parseStations(bodies: unknown[]): ParsedLayer {
  const out = new PointLayerWriter();
  const seen = new Set<number>();
  let newest = 0;
  for (const body of bodies) {
    const rows = unwrap(body);
    if (!Array.isArray(rows)) throw new ApiError('bad-response', `${NAME}: expected a station list`, NAME);
    for (const s of rows) {
      if (!isObj(s)) continue;
      const uid = num(s.uid);
      const aqi = num(s.aqi); // a string, and "-" when the station has no reading
      const lat = num(s.lat);
      const lon = num(s.lon);
      if (uid == null || aqi == null || aqi < 0 || !validLatLon(lat, lon) || seen.has(uid)) continue;
      seen.add(uid);
      const station = isObj(s.station) ? s.station : {};
      const t = Date.parse(str(station.time)) || 0;
      newest = Math.max(newest, t);
      out.add(lat!, lon!, { i: uid, a: aqi, n: str(station.name), t });
    }
  }
  return out.finish(newest);
}

const SUB_INDEX_FIELDS: Record<PollutantKey, string> = { pm25: 'pm25', pm10: 'pm10', no2: 'no2', o3: 'o3', so2: 'so2', co: 'co' };

export function parseStation(body: unknown): StationDetail {
  const d = unwrap(body);
  if (!isObj(d)) throw new ApiError('bad-response', `${NAME}: no station data`, NAME);
  const city = isObj(d.city) ? d.city : {};
  const geo = Array.isArray(city.geo) ? city.geo : [];
  const iaqi = isObj(d.iaqi) ? d.iaqi : {};
  const time = isObj(d.time) ? d.time : {};
  const subIndices: StationDetail['subIndices'] = {};
  for (const [key, field] of Object.entries(SUB_INDEX_FIELDS) as [PollutantKey, string][]) {
    const entry = iaqi[field];
    const v = isObj(entry) ? num(entry.v) : null;
    if (v != null) subIndices[key] = v;
  }
  return {
    uid: num(d.idx) ?? 0,
    name: str(city.name) || 'Unnamed station',
    lat: num(geo[0]) ?? 0,
    lon: num(geo[1]) ?? 0,
    aqi: num(d.aqi),
    // `time.v` looks like an epoch but encodes local wall-clock time. Only `iso` has the offset.
    at: Date.parse(str(time.iso)) || null,
    dominant: str(d.dominentpol) || null, // their spelling
    subIndices,
    attributions: (Array.isArray(d.attributions) ? d.attributions : []).flatMap((a) =>
      isObj(a) && str(a.name) ? [{ name: str(a.name), url: httpUrl(a.url) }] : [],
    ),
  };
}

export async function fetchStations(http: HttpClient, b: Bounds, token: string, o: GetOptions = {}): Promise<ParsedLayer> {
  const bodies = await Promise.all(
    splitBounds(b).map((p) => {
      const box = [p.south, p.west, p.north, p.east].map((n) => n.toFixed(3)).join();
      return http.getJson(`${BASE}/map/bounds/?latlng=${box}&token=${encodeURIComponent(token)}`, o);
    }),
  );
  return parseStations(bodies);
}

export async function fetchStation(http: HttpClient, uid: number, token: string, o: GetOptions = {}): Promise<StationDetail> {
  return parseStation(await http.getJson(`${BASE}/feed/@${uid}/?token=${encodeURIComponent(token)}`, o));
}
