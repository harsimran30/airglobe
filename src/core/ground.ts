import { STRIDE } from './measured';
import { PointLayerWriter } from './geojson';
import type { PointLayer } from './types';

/** One instrument on the ground, whichever network it came from. */
export interface GroundPoint {
  id: number;
  lat: number;
  lon: number;
  aqi: number;
  /** The same reading on India's scale. */
  india: number;
  /** Epoch ms of the reading. */
  t: number;
  pm25: number | null;
  pm10: number | null;
  /** Government reference monitor, as opposed to a low-cost sensor. */
  official: boolean;
  name: string;
  network: string;
}

/** Map features. `m` marks an official monitor and draws the white ring. */
export function toLayer(points: readonly GroundPoint[]): PointLayer {
  const out = new PointLayerWriter();
  let newest = 0;
  for (const p of points) {
    newest = Math.max(newest, p.t);
    out.add(p.lat, p.lon, { i: p.id, a: p.aqi, b: p.india, f: p.pm25, c: p.pm10, t: p.t, n: p.name, p: p.network, ...(p.official && { m: 1 }) });
  }
  const { rows: _, ...layer } = out.finish(newest);
  return layer;
}

/** The compact form measured.ts scans. */
export function packRows(points: readonly GroundPoint[], official: boolean): Float64Array {
  const picked = points.filter((p) => p.official === official);
  const rows = new Float64Array(picked.length * STRIDE);
  picked.forEach((p, i) => rows.set([p.lat, p.lon, p.aqi, p.t, p.id, p.india], i * STRIDE));
  return rows;
}
