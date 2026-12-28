import type { Indices } from './aqi';
export interface LatLon {
  lat: number;
  lon: number;
}

/** west may exceed east when the box crosses the antimeridian */
export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Where a live reading came from. Absent on a city means its value is a model estimate. */
export type Measured = { by: 'station'; km: number; at: number; /** Set for WAQI stations, which have a detail feed. */ uid?: number } | { by: 'sensors'; count: number; at: number };

export interface CityAqi extends LatLon {
  id: number;
  name: string;
  cc: string;
  aqi: number;
  measured?: Measured;
}

/** Cities for the current map view. */
export interface RegionResult {
  cities: CityAqi[];
  /** Hour the modelled values are valid for, epoch ms. */
  at: number;
  missing: number;
}

export interface CitiesResult {
  cities: CityAqi[];
  /** Hour the values are valid for, epoch ms. */
  at: number;
  /** Cities the provider returned nothing for. */
  missing: number;
  /** True for the preview build's frozen data. */
  snapshot?: boolean;
}

/** GeoJSON as UTF-8 bytes, so it can be transferred between threads rather than cloned. */
export interface PointLayer {
  geojson: ArrayBuffer;
  count: number;
  at: number;
  /** Networks that could not be reached this time. */
  failed?: string[];
}

/** A layer plus its raw rows (see core/measured.ts), which stay in the worker. */
export interface ParsedLayer extends PointLayer {
  rows: Float64Array;
}

export type PollutantKey = 'pm25' | 'pm10' | 'no2' | 'o3' | 'so2' | 'co';

/** Modelled air at a point. Concentrations in µg/m³. */
export interface PointDetail extends LatLon {
  aqi: number | null;
  /** The same air on every scale. */
  on: Indices;
  at: number;
  utcOffsetSec: number;
  pollutants: Partial<Record<PollutantKey, number>>;
  /** Hourly AQI and raw PM2.5; `start` is epoch ms, step is one hour. */
  hourly: { start: number; aqi: (number | null)[]; pm25?: (number | null)[] };
}

/** What the ground says about a point: a live reading if one is close, and the nearest town. */
export interface Nearby {
  live: (Measured & { aqi: number; on: Indices }) | null;
  town: { name: string; cc: string; km: number } | null;
}

/** One official station. `subIndices` are AQI values, not concentrations. */
export interface StationDetail extends LatLon {
  uid: number;
  name: string;
  aqi: number | null;
  at: number | null;
  dominant: string | null;
  subIndices: Partial<Record<PollutantKey, number>>;
  attributions: { name: string; url: string }[];
}

export interface Place extends LatLon {
  name: string;
  region: string;
  /** True when the result is a whole country rather than a point. */
  country?: boolean;
  cc?: string;
}
