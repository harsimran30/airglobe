import type { Bounds, LatLon } from './types';

export interface NamedPlace extends LatLon {
  id: number;
  name: string;
  cc: string;
}

export const MAX_IN_VIEW = 80;
const MAX_IN_MARGIN = 40;
const KM_PER_DEG = 111.2;

/** On-screen gap between dots, matched to the marker sizes in mapStyle. */
const gapPx = (zoom: number) => (zoom < 4 ? 22 : 30);

export const inside = (b: Bounds, lat: number, lon: number): boolean => {
  if (lat < b.south || lat > b.north) return false;
  // The box may run past ±180°.
  return (lon >= b.west && lon <= b.east) || (lon + 360 >= b.west && lon + 360 <= b.east) || (lon - 360 >= b.west && lon - 360 <= b.east);
};

export const widen = (b: Bounds, by: number): Bounds => {
  const dy = (b.north - b.south) * by;
  const dx = (b.east - b.west) * by;
  return { south: Math.max(-90, b.south - dy), north: Math.min(90, b.north + dy), west: b.west - dx, east: b.east + dx };
};

/** ~29 000 places, largest first. Coordinates sit in typed arrays; names are only cut out when a place is shown. */
export class PlaceIndex {
  readonly #lines: string[];
  readonly #lat: Float32Array;
  readonly #lon: Float32Array;

  constructor(text: string) {
    this.#lines = text.split('\n');
    this.#lat = new Float32Array(this.#lines.length);
    this.#lon = new Float32Array(this.#lines.length);
    this.#lines.forEach((line, i) => {
      const at = line.lastIndexOf('|');
      this.#lon[i] = Number(line.slice(at + 1));
      this.#lat[i] = Number(line.slice(line.lastIndexOf('|', at - 1) + 1, at));
    });
  }

  get size() {
    return this.#lines.length;
  }

  /**
   * The largest places in view that fit without overlapping, so zooming in reveals smaller towns.
   * Places in the wider `around` box follow, and never push one out of the view.
   */
  pick(b: Bounds, zoom: number, around?: Bounds): NamedPlace[] {
    const pxPerDeg = (512 * 2 ** zoom) / 360;
    const gap2 = gapPx(zoom) ** 2;
    const chosen: number[] = [];
    const fill = (box: Bounds, max: number, skip?: Bounds) => {
      for (let i = 0; i < this.#lines.length && chosen.length < max; i++) {
        const lat = this.#lat[i]!;
        const lon = this.#lon[i]!;
        if (!inside(box, lat, lon) || (skip && inside(skip, lat, lon))) continue;
        const stretch = 1 / Math.max(0.1, Math.cos((lat * Math.PI) / 180)); // Mercator
        const clash = chosen.some((j) => {
          const span = Math.abs(this.#lon[j]! - lon);
          const dx = Math.min(span, 360 - span) * pxPerDeg;
          const dy = (this.#lat[j]! - lat) * pxPerDeg * stretch;
          return dx * dx + dy * dy < gap2;
        });
        if (!clash) chosen.push(i);
      }
    };
    fill(b, MAX_IN_VIEW);
    if (around) fill(around, chosen.length + MAX_IN_MARGIN, b);
    return chosen.map((i) => this.#read(i));
  }

  /** The closest town within `km`, for naming a bare coordinate. */
  nearest(at: LatLon, km = 40): (NamedPlace & { km: number }) | null {
    const shrink = Math.cos((at.lat * Math.PI) / 180);
    let best = -1;
    let least = km / KM_PER_DEG;
    for (let i = 0; i < this.#lines.length; i++) {
      const span = Math.abs(this.#lon[i]! - at.lon);
      const d = Math.hypot(this.#lat[i]! - at.lat, Math.min(span, 360 - span) * shrink);
      if (d < least) [least, best] = [d, i];
    }
    return best < 0 ? null : { ...this.#read(best), km: Math.round(least * KM_PER_DEG) };
  }

  #read(i: number): NamedPlace {
    const [name, cc, lat, lon] = this.#lines[i]!.split('|') as [string, string, string, string];
    return { id: i, name, cc, lat: Number(lat), lon: Number(lon) };
  }
}
