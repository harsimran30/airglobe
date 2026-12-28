import { SCALE_IDS, type Indices, type ScaleId } from './aqi';
import type { LatLon, Nearby } from './types';

/** Flat readings kept in the worker: [lat, lon, US, epoch ms, id, India, WHO] per row. The last two are NaN for sources that only publish the US index. */
export const STRIDE = 7;
const COLUMN: Record<ScaleId, number> = { us: 2, in: 5, who: 6 };
const STATION_KM = 20;
const SENSOR_KM = 10;
/** Cheap sensors drift one by one, so a town needs three that can outvote a bad one. */
const SENSOR_QUORUM = 3;
/** CPCB often arrives 3 to 4 h late, so a tighter limit makes Indian cities flip to the model. The age is always shown beside the value. */
export const MAX_AGE_MS = 6 * 3_600_000;
const KM_PER_DEG = 111.2;
/** Air changes with time as well as place: a reading an hour older has to be this much closer to win. */
const KM_PER_HOUR = 4;

function within(rows: Float64Array, at: LatLon, km: number, now: number, scale: ScaleId): { aqi: number; row: number; rows: Float64Array; km: number; at: number; id: number }[] {
  const found = [];
  const k = Math.cos((at.lat * Math.PI) / 180);
  const dLat = km / KM_PER_DEG;
  for (let r = 0; r < rows.length; r += STRIDE) {
    const y = rows[r]! - at.lat;
    if (Math.abs(y) > dLat || now - rows[r + 3]! > MAX_AGE_MS) continue;
    const span = Math.abs(rows[r + 1]! - at.lon);
    const d = Math.hypot(y, Math.min(span, 360 - span) * k) * KM_PER_DEG;
    const aqi = rows[r + COLUMN[scale]]!;
    if (d <= km && aqi >= 0) found.push({ aqi, row: r, rows, km: d, at: rows[r + 3]!, id: rows[r + 4]! });
  }
  return found;
}

/** WAQI rows carry no concentrations, so they only have a US value. */
const onAll = ({ rows, row }: { rows: Float64Array; row: number }): Indices =>
  Object.fromEntries(SCALE_IDS.map((id) => [id, rows[row + COLUMN[id]]!] as const).filter(([, v]) => v >= 0));

export interface LiveRows {
  /** Government monitors from OpenAQ. */
  official: Float64Array | null;
  waqi: Float64Array | null;
  /** Low-cost sensors, one block per network. */
  sensors: readonly (Float64Array | null)[];
}

/** Best live reading for a place: the official station that is nearest and freshest, else the median of nearby low-cost sensors, else nothing. */
export function measuredNear(at: LatLon, live: LiveRows, now = Date.now(), scale: ScaleId = 'us'): Nearby['live'] {
  const cost = (r: { km: number; at: number }) => r.km + (Math.max(0, now - r.at) / 3_600_000) * KM_PER_HOUR;
  const nearest = (rows: Float64Array | null) => (rows ? within(rows, at, STATION_KM, now, scale).sort((a, b) => cost(a) - cost(b))[0] : undefined);
  const official = nearest(live.official);
  const waqi = nearest(live.waqi);
  const station = official && waqi ? (cost(waqi) < cost(official) ? waqi : official) : (official ?? waqi);
  if (station) return { by: 'station', aqi: station.aqi, on: onAll(station), km: Math.round(station.km), at: station.at, ...(station === waqi && { uid: station.id }) };
  const group = live.sensors.flatMap((rows) => (rows ? within(rows, at, SENSOR_KM, now, scale) : [])).sort((a, b) => a.aqi - b.aqi);
  if (group.length < SENSOR_QUORUM) return null;
  const median = group[group.length >> 1]!;
  return { by: 'sensors', aqi: median.aqi, on: onAll(median), count: group.length, at: Math.max(...group.map((g) => g.at)) };
}
