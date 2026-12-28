import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import type { Geometry, Position } from 'geojson';
import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import world from 'world-atlas/countries-110m.json';
import type { Scale } from '../core/aqi';
import type { LatLon } from '../core/types';

const OCEAN = '#1f2325';
const LAND = '#3b4042';
const LINE = '#53595b';
const TEXT = '#b9bfbf';
/** White ring: a real measurement, on stations and on cities that have one nearby. */
const MEASURED = '#f4f5f3';
const FONT = ['Barlow'];
/** Zoom where OpenFreeMap's coastline takes over from the bundled one. */
const DETAIL = 4;
export const SENSOR_MIN_ZOOM = 4;
/** From here in, the map shows the cities of the view instead of the world sample. */
export const REGION_MIN_ZOOM = 2.3;
export const STATION_MIN_ZOOM = REGION_MIN_ZOOM;
/** Further out, towns already carry their station's reading, so separate dots would only repeat it. */
const STATION_DOTS = 6;

const topo = world as unknown as Topology<{ countries: GeometryCollection }>;

/** Rings that step across ±180° (Fiji, Chukotka) would draw a band around the globe. Unroll them instead. */
const countries = (() => {
  let done: ReturnType<typeof unroll> | undefined;
  return () => (done ??= unroll());
})();
function unroll() {
  const fc = feature(topo, topo.objects.countries);
  for (const f of fc.features) {
    const g = f.geometry;
    const rings = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
    for (const ring of rings) {
      const crosses = ring.some((p, i) => i > 0 && Math.abs(p[0]! - ring[i - 1]![0]!) > 180);
      if (crosses && !ring.some((p) => p[1]! < -80)) for (const p of ring) if (p[0]! < 0) p[0]! += 360;
    }
  }
  return fc;
}

const outerRings = (g: Geometry | undefined): Position[][] => (g?.type === 'Polygon' ? [g.coordinates[0]!] : g?.type === 'MultiPolygon' ? g.coordinates.map((p) => p[0]!) : []);

const inside = (ring: Position[], { lat, lon }: LatLon): boolean =>
  ring.reduce((odd, [x, y], i) => {
    const [px, py] = ring[(i || ring.length) - 1]!;
    return y! > lat !== py! > lat && lon < ((px! - x!) * (lat - y!)) / (py! - y!) + x! ? !odd : odd;
  }, false);

/**
 * Box of a country's largest polygon, so overseas territories don't stretch it.
 * The atlas and the geocoder spell some names differently ("United States of America", "Dem. Rep. Congo"), so location decides then.
 */
export function countryBox({ name, ...at }: LatLon & { name: string }): [number, number, number, number] | null {
  const all = countries().features;
  const outer = outerRings((all.find((f) => (f.properties as { name?: string } | null)?.name === name) ?? all.find((f) => outerRings(f.geometry).some((r) => inside(r, at))))?.geometry);
  let best: [number, number, number, number] | null = null;
  for (const ring of outer) {
    const x = ring.map((p) => p[0]!);
    const y = ring.map((p) => p[1]!);
    const box: [number, number, number, number] = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
    const area = (b: typeof box) => (b[2] - b[0]) * (b[3] - b[1]);
    if (!best || area(box) > area(best)) best = box;
  }
  return best;
}

/** A point's AQI, or the mean AQI of a cluster. `a` holds the US index and `b` India's. */
const value = (s: Scale): ExpressionSpecification => {
  const key = s.id === 'us' ? 'a' : 'b';
  return ['case', ['has', 'point_count'], ['/', ['get', `sum_${key}`], ['get', 'point_count']], ['get', key]];
};

const byBand = (pick: 'color' | 'ink', s: Scale): ExpressionSpecification =>
  ['step', value(s), s.bands[0]![pick], ...s.bands.slice(0, -1).flatMap((b, i) => [b.max + 0.5, s.bands[i + 1]![pick]])] as unknown as ExpressionSpecification;

export const bandFilter = (band: number | null, s: Scale): ExpressionSpecification | null =>
  band == null ? null : ['all', ['>', value(s), band ? s.bands[band - 1]!.max + 0.5 : -1], ['<=', value(s), Math.min(s.bands[band]!.max, 1e6) + 0.5]];

/** The parts of a data layer that depend on the scale: [layer suffix, paint or layout, property, value]. */
export const scaled = (s: Scale): [part: string, kind: 'paint' | 'layout', prop: any, value: any][] => [
  ['dot', 'paint', 'circle-color', byBand('color', s)],
  ['dot', 'layout', 'circle-sort-key', ['coalesce', ['get', s.id === 'us' ? 'a' : 'b'], 0]],
  ['num', 'paint', 'text-color', byBand('ink', s)],
  ['num', 'layout', 'text-field', ['to-string', ['round', value(s)]]],
];

export type LayerId = 'cities' | 'sensors' | 'stations';
export const DATA_LAYERS: Record<LayerId, string[]> = {
  cities: ['cities-dot', 'cities-num'],
  sensors: ['sensors-dot', 'sensors-num'],
  stations: ['stations-dot', 'stations-num'],
};

const empty = { type: 'FeatureCollection' as const, features: [] };
const clustered = { type: 'geojson' as const, data: empty, cluster: true, clusterRadius: 38, clusterMaxZoom: 11, clusterProperties: { sum_a: ['+', ['get', 'a']], sum_b: ['+', ['coalesce', ['get', 'b'], 0]] } };

function points(id: LayerId, minzoom: number, numbersFrom: number, stroke: string, scale: Scale): LayerSpecification[] {
  const clusterSize: ExpressionSpecification = ['step', ['coalesce', ['get', 'point_count'], 1], 0, 2, 3, 25, 6, 200, 10];
  return [
    {
      id: `${id}-dot`,
      type: 'circle',
      source: id,
      minzoom,
      layout: { 'circle-sort-key': ['coalesce', ['get', scale.id === 'us' ? 'a' : 'b'], 0] },
      paint: {
        'circle-color': byBand('color', scale),
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 0, 3.5, 2, 5.5, REGION_MIN_ZOOM, ['+', 9, clusterSize], 4, ['+', 11, clusterSize], 10, ['+', 13, clusterSize]],
        'circle-stroke-color': ['case', ['has', 'm'], MEASURED, stroke],
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 0, 0.75, 4, 2],
      },
    },
    {
      id: `${id}-num`,
      type: 'symbol',
      source: id,
      minzoom: numbersFrom,
      layout: { 'text-field': ['to-string', ['round', value(scale)]], 'text-font': ['Barlow Condensed'], 'text-size': ['interpolate', ['linear'], ['zoom'], REGION_MIN_ZOOM, 12, 4, 14], 'text-allow-overlap': true, 'text-ignore-placement': true },
      paint: { 'text-color': byBand('ink', scale) },
    },
  ];
}

export function buildStyle(scale: Scale): StyleSpecification {
  const omt = { source: 'osm' } as const;
  const name: ExpressionSpecification = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
  return {
    version: 8,
    projection: { type: 'globe' },
    sources: {
      world: { type: 'geojson', data: countries() },
      borders: { type: 'geojson', data: mesh(topo, topo.objects.countries, (a, b) => a !== b) },
      osm: {
        type: 'vector',
        url: 'https://tiles.openfreemap.org/planet',
        attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://openmaptiles.org">© OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>',
      },
      cities: { type: 'geojson', data: empty },
      sensors: { ...clustered } as never,
      stations: { ...clustered } as never,
    },
    layers: [
      { id: 'ocean', type: 'background', paint: { 'background-color': OCEAN } },
      { id: 'land', type: 'fill', source: 'world', paint: { 'fill-color': LAND, 'fill-antialias': true } },
      { id: 'border', type: 'line', source: 'borders', paint: { 'line-color': LINE, 'line-width': 0.7 } },
      { id: 'water', type: 'fill', ...omt, 'source-layer': 'water', minzoom: DETAIL, paint: { 'fill-color': OCEAN } },
      { id: 'road', type: 'line', ...omt, 'source-layer': 'transportation', minzoom: 7, filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]], paint: { 'line-color': '#4a5052', 'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.6, 14, 4] } },
      { id: 'street', type: 'line', ...omt, 'source-layer': 'transportation', minzoom: 12, filter: ['in', ['get', 'class'], ['literal', ['secondary', 'tertiary', 'minor']]], paint: { 'line-color': '#42484a', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 16, 4] } },
      { id: 'admin', type: 'line', ...omt, 'source-layer': 'boundary', minzoom: DETAIL, filter: ['<=', ['get', 'admin_level'], 2], paint: { 'line-color': '#6a7173', 'line-width': 0.9 } },
      {
        id: 'place',
        type: 'symbol',
        ...omt,
        'source-layer': 'place',
        minzoom: DETAIL,
        filter: ['in', ['get', 'class'], ['literal', ['city', 'town', 'village', 'suburb']]],
        layout: { 'text-field': name, 'text-font': FONT, 'text-size': ['match', ['get', 'class'], 'city', 14, 12], 'text-anchor': 'top', 'text-offset': [0, 1.2], 'symbol-sort-key': ['get', 'rank'] },
        paint: { 'text-color': TEXT, 'text-halo-color': OCEAN, 'text-halo-width': 1.2 },
      },
      ...points('sensors', SENSOR_MIN_ZOOM, SENSOR_MIN_ZOOM, LAND, scale),
      ...points('cities', 0, REGION_MIN_ZOOM, '#101112', scale),
      ...points('stations', STATION_DOTS, STATION_DOTS, MEASURED, scale),
    ],
  };
}

/** Swap to the detailed coastline once its tiles really load; offline, the bundled one stays. */
export function useDetailedLand(map: { setPaintProperty(l: string, p: string, v: unknown): void; setLayerZoomRange(l: string, a: number, b: number): void }): void {
  map.setPaintProperty('ocean', 'background-color', ['step', ['zoom'], OCEAN, DETAIL, LAND]);
  map.setLayerZoomRange('land', 0, DETAIL);
  map.setLayerZoomRange('border', 0, DETAIL);
}
