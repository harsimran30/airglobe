import type { ScaleId } from './aqi';
import type { LatLon, Measured } from './types';

/** Flat readings kept in the worker: [lat, lon, US AQI, epoch ms, id, India AQI] per row. India is NaN for sources that only publish the US index. */
export const STRIDE = 6;
const COLUMN: Record<ScaleId, number> = { us: 2, in: 5 };
const STATION_KM = 20;
const SENSOR_KM = 10;
/** Cheap sensors drift one by one, so a town needs three that can outvote a bad one. */
const SENSOR_QUORUM = 3;
/** CPCB and others publish 1 to 3 h behind. The age is always shown beside the value. */
const MAX_AGE_MS = 4 * 3_600_000;
const KM_PER_DEG = 111.2;

function within(rows: Float64Array, at: LatLon, km: number, now: number, scale: ScaleId): { aqi: number; km: number; at: number; id: number }[] {
  const found = [];
  const k = Math.cos((at.lat * Math.PI) / 180);
  const dLat = km / KM_PER_DEG;
  for (let r = 0; r < rows.length; r += STRIDE) {
    const y = rows[r]! - at.lat;
    if (Math.abs(y) > dLat || now - rows[r + 3]! > MAX_AGE_MS) continue;
    const span = Math.abs(rows[r + 1]! - at.lon);
    const d = Math.hypot(y, Math.min(span, 360 - span) * k) * KM_PER_DEG;
    const aqi = rows[r + COLUMN[scale]]!;
    if (d <= km && aqi >= 0) found.push({ aqi, km: d, at: rows[r + 3]!, id: rows[r + 4]! });
  }
  return found;
}

export interface LiveRows {
  /** Government monitors from OpenAQ. */
  official: Float64Array | null;
  waqi: Float64Array | null;
  /** Low-cost sensors, one block per network. */
  sensors: readonly (Float64Array | null)[];
}

/** Best live reading for a place: the nearest official station, else the median of nearby low-cost sensors, else nothing. */
export function measuredNear(at: LatLon, live: LiveRows, now = Date.now(), scale: ScaleId = 'us'): (Measured & { aqi: number }) | null {
  const nearest = (rows: Float64Array | null) => (rows ? within(rows, at, STATION_KM, now, scale).sort((a, b) => a.km - b.km)[0] : undefined);
  const official = nearest(live.official);
  const waqi = nearest(live.waqi);
  const station = official && waqi ? (waqi.km < official.km ? waqi : official) : (official ?? waqi);
  if (station) return { by: 'station', aqi: station.aqi, km: Math.round(station.km), at: station.at, ...(station === waqi && { uid: station.id }) };
  const group = live.sensors.flatMap((rows) => (rows ? within(rows, at, SENSOR_KM, now, scale) : [])).sort((a, b) => a.aqi - b.aqi);
  if (group.length < SENSOR_QUORUM) return null;
  return { by: 'sensors', aqi: group[group.length >> 1]!.aqi, count: group.length, at: Math.max(...group.map((g) => g.at)) };
}
