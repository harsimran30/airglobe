import type { DataSource } from '../app';
import { pm25ToAqi, pmIndex, pmIndices, type ScaleId } from '../core/aqi';
import { toLayer } from '../core/ground';
import cityRows from '../data/cities.json';
import { ApiError } from '../core/errors';
import type { Bounds, CitiesResult, CityAqi, LatLon, Nearby, Place, PointDetail, RegionResult } from '../core/types';
import { countryName } from '../ui/dom';
import frozen from './snapshot.json';

/** Frozen real readings for `vite build --mode preview`, for places that block outside requests. Not in the live build. */
const at = frozen.at;
const rows = frozen.rows as (number[] | [...number[], number[]])[];
const cities = rows.map((r, id) => {
  const [name, cc, lat, lon] = cityRows[id] as [string, string, number, number];
  return { id, name, cc, lat, lon, aqi: r[0] as number };
});

const near = (a: LatLon, b: LatLon) => Math.abs(a.lat - b.lat) < 0.2 && Math.abs(a.lon - b.lon) < 0.2;
const australia = (frozen.australia as [string, number, number, number, number, number][]).map(([name, lat, lon, aqi, pm25, pm10], i) => ({ id: 1000 + i, name, cc: 'AU', lat, lon, aqi, pm25, pm10 }));
const monitors = (frozen.monitors as [string, string, number, number, number][]).map(([cc, name, pm25, lon, lat], i) => ({ id: 2000 + i, cc, name, pm25, lat, lon, aqi: pm25ToAqi(pm25)! }));
const everywhere: CityAqi[] = [
  // one label per metro area; every monitor is in the sensor layer
  ...monitors.filter((m, i) => !monitors.slice(0, i).some((o) => Math.abs(o.lat - m.lat) < 0.6 && Math.abs(o.lon - m.lon) < 0.6)).map(({ pm25: _, ...m }): CityAqi => ({ ...m, measured: { by: 'station', km: 0, at: frozen.monitorsAt } })),
  ...australia.map(({ pm25: _, pm10: __, ...c }) => c), ...cities.filter((c) => !australia.some((a) => near(a, c)) && !monitors.some((m) => near(m, c)))];

const pointUs = (p: LatLon): Omit<PointDetail, 'on'> => {
    const id = cities.findIndex((c) => near(c, p));
    const town = australia.find((a) => near(a, p));
    if (id < 0 && town) return { ...p, aqi: town.aqi, at, utcOffsetSec: 36_000, pollutants: { pm25: town.pm25, pm10: town.pm10 }, hourly: { start: at, aqi: [] } };
    const monitor = monitors.find((m) => near(m, p));
    if (id < 0 && monitor) return { ...p, aqi: null, at, utcOffsetSec: 0, pollutants: { pm25: monitor.pm25 }, hourly: { start: at, aqi: [] } };
    if (id < 0) throw new ApiError('unavailable', 'This preview holds a few cities only. The live app covers any point.');
    const [aqi, offset, pm25, pm10, no2, o3, so2, co, hourly] = rows[id] as [number, number, number, number, number, number, number, number, number[]?];
    return { ...p, aqi, at, utcOffsetSec: offset * 60, pollutants: { pm25, pm10, no2, o3, so2, co }, hourly: { start: at - 24 * 3_600_000, aqi: hourly ?? [] } };
  };

/** The sample holds US index values, so the other scales are worked out from its PM readings. */
const particles = (p: LatLon): [number | null, number | null] => {
  const m = monitors.find((x) => near(x, p)) ?? australia.find((x) => near(x, p));
  if (m) return [m.pm25, 'pm10' in m ? (m.pm10 as number) : null];
  const r = rows[cities.findIndex((c) => near(c, p))] as number[] | undefined;
  return [r?.[2] ?? null, r?.[3] ?? null];
};
const onScale = (list: CityAqi[], scale: ScaleId): CityAqi[] =>
  scale === 'us' ? list : list.flatMap((c) => { const aqi = pmIndex(scale, ...particles(c)); return aqi == null ? [] : [{ ...c, aqi }]; });

const api = {
  nearby: ([p, scale]: [LatLon, ScaleId]): Nearby => {
    const m = monitors.find((x) => near(x, p));
    return { town: null, live: m ? { by: 'station', km: 0, at: frozen.monitorsAt, aqi: pmIndex(scale, m.pm25, null)!, on: pmIndices(m.pm25, null) } : null };
  },
  sensors: () => toLayer(monitors.map((m) => ({ ...m, on: pmIndices(m.pm25, null), t: frozen.monitorsAt, pm10: null, official: true, network: m.cc === 'IN' ? 'CPCB' : 'AirNow' }))),
  region: ([b, , use]: [Bounds, number, { scale: ScaleId }]): RegionResult => ({
    cities: onScale(everywhere, use.scale).filter((c) => c.lat >= b.south && c.lat <= b.north && [0, 360, -360].some((t) => c.lon + t >= b.west && c.lon + t <= b.east)),
    at,
    missing: 0,
  }),
  cities: ([scale]: [ScaleId]): CitiesResult => ({ cities: onScale(cities, scale), at, missing: 0, snapshot: true }),
  point: ([p, scale]: [LatLon, ScaleId]): PointDetail => {
    const d = pointUs(p);
    const pm = [d.pollutants.pm25 ?? null, d.pollutants.pm10 ?? null] as const;
    const on = pmIndices(...pm);
    return scale === 'us' ? { ...d, on } : { ...d, on, aqi: pmIndex(scale, ...pm), hourly: { ...d.hourly, aqi: [] } };
  },
  search: ([q]: [string]): Place[] => [
    ...[['Australia', 'AU'], ['India', 'IN'], ['United States of America', 'US']].filter(([n, cc]) => n!.toLowerCase().startsWith(q.toLowerCase()) || cc!.toLowerCase() === q.slice(0, 2).toLowerCase() && q.length < 4).map(([name, cc]) => ({ name: name!, cc: cc!, region: 'Country', lat: 0, lon: 0, country: true })),
    ...everywhere.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).slice(0, 6).map((c) => ({ name: c.name, region: countryName(c.cc), lat: c.lat, lon: c.lon })),
  ],
  now: ([places]: [LatLon[]]): null[] => places.map(() => null),
};

export class PreviewClient {
  call = (async (method: string, args: unknown[] = []) => {
    const fn = (api as unknown as Record<string, (a: unknown[]) => unknown>)[method];
    if (!fn) throw new ApiError('unavailable', 'That needs the live app.');
    return fn(args);
  }) as DataSource['call'];
  dispose(): void {}
}
