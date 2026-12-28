import type { LatLon } from './types';

export type LinkedPlace = LatLon & { name: string; region: string };

const TEXT_MAX = 80;

/** Places live in the URL fragment, which browsers never send to the server. */
export const toHash = (p: LinkedPlace): string => `#${new URLSearchParams({ at: `${+p.lat.toFixed(4)},${+p.lon.toFixed(4)}`, name: p.name, ...(p.region && { in: p.region }) })}`;

/** Links come from strangers: anything malformed gives null, and text is capped. */
export function fromHash(hash: string): LinkedPlace | null {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(q.get('at') ?? '');
  if (!m) return null;
  const [lat, lon] = [Number(m[1]), Number(m[2])];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const text = (key: string) => (q.get(key) ?? '').trim().slice(0, TEXT_MAX);
  return { lat, lon, name: text('name') || 'Shared place', region: text('in') };
}
