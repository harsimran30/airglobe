/** Every provider payload is `unknown` until it has been through these. */
export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Accepts numbers and numeric strings. Unlike Number(), rejects '', null, '-' and booleans. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export const validLatLon = (lat: number | null, lon: number | null): boolean =>
  lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

export const httpUrl = (v: unknown): string => (/^https?:\/\//i.test(str(v)) ? str(v) : '');
