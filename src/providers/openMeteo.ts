import { combine, nowcast, NOWCAST_HOURS, pmIndex, SCALE_IDS, type Indices, type ScaleId } from '../core/aqi';
import { ApiError } from '../core/errors';
import { isObj, num, str, type Obj } from '../core/guards';
import type { HttpClient, GetOptions } from '../core/http';
import type { LatLon, Place, PointDetail, PollutantKey } from '../core/types';

/**
 * Open-Meteo air quality: CAMS model output, not sensors. ~45 km cells globally, ~11 km in Europe.
 * No key. The free tier is non-commercial: 600 calls/min, 5 000/h, 10 000/day.
 */
const AIR = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const GEOCODE = 'https://geocoding-api.open-meteo.com/v1/search';
const NAME = 'Open-Meteo';

export const OPEN_METEO_LIMITS = { maxConcurrent: 3, capacity: 550, refillPerSec: 9 };
/** Keeps URLs well below the usual 8 KB request-line limit. */
export const CHUNK = 100;
export const HORIZON_HOURS = 13;
const HOUR = 3_600_000;

/** Hourly AQI for many places; one row per place, -1 where the model has no value. */
export interface AqiMatrix {
  start: number;
  hours: number;
  /** Values per scale. India's and WHO's come from particles alone. */
  planes: Record<ScaleId, Int16Array>;
  /** False when some batches failed and left holes. */
  complete: boolean;
}

/**
 * Their `us_aqi` uses 24-hour means for particles, so it trails a smoke event by hours. We ask for
 * hourly PM instead and apply the EPA NowCast. Gas indices already use 1 to 8-hour windows.
 */
const GASES = ['us_aqi_ozone', 'us_aqi_nitrogen_dioxide', 'us_aqi_sulphur_dioxide', 'us_aqi_carbon_monoxide'];
const HOURLY = ['pm2_5', 'pm10', ...GASES].join();
/** Earlier hours the NowCast needs before the first one shown. */
const LEAD = NOWCAST_HOURS - 1;

const seriesOf = (hourly: Obj, field: string): (number | null)[] => (Array.isArray(hourly[field]) ? (hourly[field] as unknown[]).map(num) : []);

const blank = (size: number): AqiMatrix['planes'] => ({ us: new Int16Array(size).fill(-1), in: new Int16Array(size).fill(-1), who: new Int16Array(size).fill(-1) });

function currentAqi(hourly: Obj, scale: ScaleId): (number | null)[] {
  const series = (field: string) => seriesOf(hourly, field);
  const pm25 = series('pm2_5');
  const pm10 = series('pm10');
  const gases = scale === 'us' ? GASES.map(series) : [];
  const n = Array.isArray(hourly.time) ? hourly.time.length : 0;
  return Array.from({ length: Math.max(0, n - LEAD) }, (_, i) => {
    const h = i + LEAD;
    return combine(pmIndex(scale, nowcast(pm25, h), nowcast(pm10, h)), ...gases.map((g) => g[h] ?? null));
  });
}

const bad = (why: string) => new ApiError('bad-response', `${NAME}: ${why}`, NAME);

/** The API answers one location with an object and several with an array. */
const rowsOf = (body: unknown): unknown[] => (Array.isArray(body) ? body : [body]);

export function parseAqiMatrix(body: unknown, expected: number): AqiMatrix {
  const rows = rowsOf(body);
  if (rows.length !== expected) throw bad(`expected ${expected} locations, got ${rows.length}`);
  const planes = blank(expected * HORIZON_HOURS);
  let start = 0;
  rows.forEach((row, r) => {
    const hourly = isObj(row) ? row.hourly : null;
    if (!isObj(hourly) || !Array.isArray(hourly.time)) return;
    const t0 = num(hourly.time[LEAD]);
    if (t0 == null) return;
    start ||= t0 * 1000;
    if (t0 * 1000 !== start) throw bad('locations are on different time axes');
    for (const scale of SCALE_IDS) {
      const aqi = currentAqi(hourly, scale);
      for (let h = 0; h < HORIZON_HOURS; h++) planes[scale][r * HORIZON_HOURS + h] = Math.round(aqi[h] ?? -1);
    }
  });
  if (!start) throw bad('no hourly data');
  return { start, hours: HORIZON_HOURS, planes, complete: true };
}

/** Column for `now`, or -1 once the forecast horizon has passed. */
export function matrixHour(m: Pick<AqiMatrix, 'start' | 'hours'>, now: number): number {
  const h = Math.floor((now - m.start) / HOUR);
  return h >= 0 && h < m.hours ? h : -1;
}

/**
 * Asks for the next 13 hours once instead of the current hour 13 times. The model only updates
 * every 12 h, so this loses nothing and cuts quota use by an order of magnitude.
 * Each location is budgeted as one call, the conservative reading of their pricing page.
 */
export async function fetchAqiMatrix(http: HttpClient, at: readonly LatLon[], o: GetOptions = {}): Promise<AqiMatrix> {
  const chunks: LatLon[][] = [];
  for (let i = 0; i < at.length; i += CHUNK) chunks.push(at.slice(i, i + CHUNK));
  const settled = await Promise.allSettled(
    chunks.map(async (c) => {
      const url =
        `${AIR}?latitude=${c.map((p) => p.lat).join()}&longitude=${c.map((p) => p.lon).join()}` +
        `&hourly=${HOURLY}&past_hours=${LEAD}&forecast_hours=${HORIZON_HOURS}&timeformat=unixtime`;
      return parseAqiMatrix(await http.getJson(url, { timeoutMs: 30_000, ...o, cost: c.length }), c.length);
    }),
  );
  const good = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
  if (!good.length) throw (settled[0] as PromiseRejectedResult | undefined)?.reason ?? bad('nothing requested');
  // Chunks can straddle the top of the hour. Align them all on the latest start.
  const start = Math.max(...good.map((g) => g.start));
  const planes = blank(at.length * HORIZON_HOURS);
  settled.forEach((s, ci) => {
    if (s.status !== 'fulfilled') return;
    const shift = (start - s.value.start) / HOUR;
    const n = chunks[ci]!.length;
    for (let r = 0; r < n; r++)
      for (let h = shift; h < HORIZON_HOURS; h++) {
        for (const id of SCALE_IDS) planes[id][(ci * CHUNK + r) * HORIZON_HOURS + h - shift] = s.value.planes[id][r * HORIZON_HOURS + h]!;
      }
  });
  return { start, hours: HORIZON_HOURS, planes, complete: good.length === chunks.length };
}

const POLLUTANT_FIELDS: Record<PollutantKey, string> = {
  pm25: 'pm2_5',
  pm10: 'pm10',
  no2: 'nitrogen_dioxide',
  o3: 'ozone',
  so2: 'sulphur_dioxide',
  co: 'carbon_monoxide',
};

export function parsePoint(body: unknown, at: LatLon, scale: ScaleId = 'us'): PointDetail {
  const row = rowsOf(body)[0];
  if (!isObj(row) || !isObj(row.current) || !isObj(row.hourly)) throw bad('no current conditions');
  const current: Obj = row.current;
  const time = Array.isArray(row.hourly.time) ? row.hourly.time : [];
  const aqi = currentAqi(row.hourly, scale);
  const start = (num(time[LEAD]) ?? 0) * 1000;
  const at0 = (num(current.time) ?? 0) * 1000;
  const pollutants: PointDetail['pollutants'] = {};
  for (const [key, field] of Object.entries(POLLUTANT_FIELDS) as [PollutantKey, string][]) {
    const v = num(current[field]);
    if (v != null) pollutants[key] = v;
  }
  const now = Math.floor((at0 - start) / HOUR);
  const on: Indices = {};
  for (const id of SCALE_IDS) {
    const v = currentAqi(row.hourly, id)[now];
    if (v != null) on[id] = Math.round(v);
  }
  return {
    ...at,
    aqi: aqi[now] ?? null,
    on,
    at: at0,
    utcOffsetSec: num(row.utc_offset_seconds) ?? 0,
    pollutants,
    hourly: { start, aqi, pm25: seriesOf(row.hourly, 'pm2_5').slice(LEAD) },
  };
}

export async function fetchPoint(http: HttpClient, at: LatLon, scale: ScaleId, o: GetOptions = {}): Promise<PointDetail> {
  const url =
    `${AIR}?latitude=${at.lat}&longitude=${at.lon}&current=${Object.values(POLLUTANT_FIELDS).join()}` +
    `&hourly=${HOURLY}&past_hours=${24 + LEAD}&forecast_hours=48&timeformat=unixtime&timezone=auto`;
  return parsePoint(await http.getJson(url, o), at, scale);
}

/** `results` is absent, not empty, when nothing matches. */
export function parsePlaces(body: unknown): Place[] {
  const results = isObj(body) && Array.isArray(body.results) ? body.results : [];
  return results.flatMap((r) => {
    if (!isObj(r)) return [];
    const lat = num(r.latitude);
    const lon = num(r.longitude);
    if (lat == null || lon == null) return [];
    const region = [...new Set([str(r.admin1), str(r.country)])].filter((s) => s && s !== r.name).join(', ');
    return [{ name: str(r.name), region, lat, lon, ...(/^PCL/.test(str(r.feature_code)) && { country: true, cc: str(r.country_code) }) }];
  });
}

export async function searchPlaces(http: HttpClient, query: string, o: GetOptions = {}): Promise<Place[]> {
  return parsePlaces(await http.getJson(`${GEOCODE}?name=${encodeURIComponent(query)}&count=6&language=en&format=json`, o));
}
