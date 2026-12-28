import type { ParsedLayer } from './types';

/** Encodes points to GeoJSON bytes without building a feature-object graph first. */
export class PointLayerWriter {
  #parts: string[] = [];
  #rows: number[] = [];

  /** `i`, `a`, `b` and `t` are the id, US AQI, India AQI and epoch ms that measured.ts relies on. */
  add(lat: number, lon: number, props: { i: number; a: number | null; b?: number; t: number } & Record<string, string | number | null>): void {
    if (props.a != null) this.#rows.push(lat, lon, props.a, props.t, props.i, props.b ?? NaN);
    this.#parts.push(
      `{"type":"Feature","geometry":{"type":"Point","coordinates":[${lon},${lat}]},"properties":${JSON.stringify(props)}}`,
    );
  }

  finish(at: number): ParsedLayer {
    const count = this.#parts.length;
    const text = `{"type":"FeatureCollection","features":[${this.#parts.join(',')}]}`;
    const rows = Float64Array.from(this.#rows);
    this.#parts = [];
    this.#rows = [];
    return { geojson: new TextEncoder().encode(text).buffer as ArrayBuffer, count, at, rows };
  }
}
