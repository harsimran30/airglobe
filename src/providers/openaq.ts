import { pmIndex } from '../core/aqi';
import { ApiError } from '../core/errors';
import type { GroundPoint } from '../core/ground';
import { isObj, num, str, validLatLon } from '../core/guards';
import type { GetOptions, HttpClient } from '../core/http';

/**
 * OpenAQ's latest readings (CPCB, AirNow, AirGradient, Clarity and ~100 more networks) through Esri's
 * hourly public feed. OpenAQ's own API blocks browsers; this one allows them and needs no key.
 * Feed: https://www.arcgis.com/home/item.html?id=8dcf5d4e124f480fa8c529fbe25ba04e
 */
const BASE = 'https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/Air_Quality_PM25_Latest_Results/FeatureServer';
const NAME = 'OpenAQ';
const LAYERS = { pm25: 0, pm10: 1 } as const;
type Pollutant = keyof typeof LAYERS;

export const OPENAQ_LIMITS = { maxConcurrent: 2, capacity: 40, refillPerSec: 1 };
/** Stations report hourly and the feed itself runs hourly, so honest readings can be 2 to 3 h old. */
const MAX_AGE_MS = 6 * 3_600_000;
/** Clocks on some instruments run ahead. */
const MAX_AHEAD_MS = 15 * 60_000;
const MAX_PAGES = 20;
/** Above these, instruments are reporting an error code. */
const LIMIT = { pm25: 985, pm10: 5000 };

/** AirGradient's indoor models carry an "(I-" part number. */
const isIndoor = (instrument: string) => /\(I-/.test(instrument);
const isOfficial = (instrument: string) => /government|reference/i.test(instrument);

/** ArcGIS reports failures as HTTP 200 with an `error` object. */
export function parsePage(body: unknown): { rows: unknown[]; more: boolean } {
  if (isObj(body) && isObj(body.error)) throw new ApiError('bad-response', `${NAME}: ${str(body.error.message) || 'query failed'}`, NAME);
  if (!isObj(body) || !Array.isArray(body.features)) throw new ApiError('bad-response', `${NAME}: no feature list`, NAME);
  return { rows: body.features, more: body.exceededTransferLimit === true };
}

/** Joins the PM2.5 and PM10 layers on location id. */
export function parseOpenAq(pages: Record<Pollutant, unknown[]>, now = Date.now()): GroundPoint[] {
  const byId = new Map<number, GroundPoint>();
  for (const key of Object.keys(LAYERS) as Pollutant[]) {
    for (const f of pages[key]) {
      if (!isObj(f) || !isObj(f.attributes) || !isObj(f.geometry)) continue;
      const a = f.attributes;
      const id = num(a.location_id);
      const lat = num(f.geometry.y);
      const lon = num(f.geometry.x);
      const value = num(a.value);
      const t = Date.parse(str(a.lastUpdated));
      const instrument = str(a.instrument_name);
      const official = isOfficial(instrument);
      if (id == null || value == null || value < 0 || value >= LIMIT[key] || !validLatLon(lat, lon) || isIndoor(instrument)) continue;
      if (!(now - t <= MAX_AGE_MS) || t - now > MAX_AHEAD_MS) continue;
      if (value === 0 && !official) continue; // a dead low-cost sensor; official monitors do round to 0
      const p = byId.get(id) ?? { id, lat: lat!, lon: lon!, aqi: 0, india: 0, t, pm25: null, pm10: null, official, name: str(a.location) || 'Unnamed monitor', network: str(a.provider_name) || 'OpenAQ' };
      p[key] = value;
      p.t = Math.min(p.t, t); // never claim to be fresher than the older half
      p.aqi = pmIndex('us', p.pm25, p.pm10) ?? 0;
      p.india = pmIndex('in', p.pm25, p.pm10) ?? 0;
      byId.set(id, p);
    }
  }
  return [...byId.values()];
}

async function fetchLayer(http: HttpClient, key: Pollutant, o: GetOptions): Promise<unknown[]> {
  const since = new Date(Date.now() - MAX_AGE_MS).toISOString().replace(/\.\d+Z$/, 'Z'); // the field is ISO text, so this compares correctly
  const rows: unknown[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({
      where: `lastUpdated>='${since}'`,
      outFields: 'location_id,location,lastUpdated,value,provider_name,instrument_name',
      orderByFields: 'OBJECTID',
      outSR: '4326',
      geometryPrecision: '4',
      resultOffset: String(rows.length),
      resultRecordCount: '5000',
      maxRecordCountFactor: '5',
      f: 'json',
    });
    const got = parsePage(await http.getJson(`${BASE}/${LAYERS[key]}/query?${q}`, { timeoutMs: 30_000, ...o }));
    rows.push(...got.rows);
    if (!got.more || !got.rows.length) break; // the server may cap a page below what we ask for
  }
  return rows;
}

export async function fetchOpenAq(http: HttpClient, o: GetOptions = {}): Promise<GroundPoint[]> {
  const [pm25, pm10] = await Promise.all([
    fetchLayer(http, 'pm25', o),
    fetchLayer(http, 'pm10', o).catch(() => []), // PM2.5 alone is still useful
  ]);
  return parseOpenAq({ pm25, pm10 });
}
