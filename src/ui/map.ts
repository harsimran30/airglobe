import { AttributionControl, Map as GlMap, Marker, setWorkerUrl, type GeoJSONSource, type MapGeoJSONFeature, type MapMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import glWorkerCode from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';
import type { Scale } from '../core/aqi';
import { Disposer } from '../core/lifecycle';
import type { Bounds, CityAqi, LatLon, PointLayer } from '../core/types';
import { h } from './dom';
import { bandFilter, buildStyle, countryBox, DATA_LAYERS, REGION_MIN_ZOOM, scaled, useDetailedLand, type LayerId } from './mapStyle';

export type Hit = { layer: LayerId | null; at: LatLon; props: Record<string, any> };

export interface MapEvents {
  onPick(hit: Hit): void;
  onView(): void;
}

const TOUCH_RADIUS = 14;
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export type MapSurface = Pick<MapView, 'zoom' | 'bounds' | 'setCities' | 'setPoints' | 'setVisible' | 'setScale' | 'highlightBand' | 'select' | 'showCountry' | 'setInsets' | 'toggleGlobe' | 'dispose'>;

/** Stands in when the device can't create a WebGL2 context, so lists, search and details still work. */
export const noMap: MapSurface = {
  zoom: 0,
  bounds: { south: 0, west: 0, north: 0, east: 0 },
  setCities: async () => {},
  setPoints: async () => {},
  setVisible: async () => {},
  setScale: async () => {},
  highlightBand: async () => {},
  select: () => {},
  showCountry: () => false,
  setInsets: () => {},
  toggleGlobe: () => false,
  dispose: () => {},
};

const hasWebGl = (): boolean => {
  const gl = document.createElement('canvas').getContext('webgl2');
  gl?.getExtension('WEBGL_lose_context')?.loseContext(); // browsers cap live contexts
  return gl != null;
};

export function createMap(container: HTMLElement, scale: Scale, events: MapEvents): MapSurface {
  return hasWebGl() ? new MapView(container, scale, events) : noMap;
}

class MapView {
  readonly #map: GlMap;
  readonly #d = new Disposer();
  readonly #ready: Promise<void>;
  readonly #writes = new Map<LayerId, Promise<void>>();
  #insets = { top: 0, bottom: 0, left: 0, right: 0 };
  #marker: Marker | undefined;
  /** Fingerprint of the cities on the map, so an unchanged refresh costs nothing. */
  #shown = '';
  #scale: Scale;

  constructor(container: HTMLElement, scale: Scale, private readonly events: MapEvents) {
    this.#scale = scale;
    const workerUrl = URL.createObjectURL(new Blob([glWorkerCode], { type: 'text/javascript' }));
    this.#d.add(() => URL.revokeObjectURL(workerUrl));
    setWorkerUrl(workerUrl);
    // The viewer's own longitude, guessed from the clock; no location prompt.
    const lon = -new Date().getTimezoneOffset() / 4;
    const map = (this.#map = new GlMap({
      container,
      style: buildStyle(scale),
      center: [lon, 22],
      zoom: Math.min(2.2, Math.log2(Math.min(innerWidth, innerHeight) / 210)),
      maxZoom: 16,
      attributionControl: false,
      maxTileCacheSize: 60,
      // Numbers belong to their dots: fading them makes every refresh flicker.
      fadeDuration: 0,
      // Phones report 3 or more, which more than doubles the pixels to fill for no visible gain.
      pixelRatio: Math.min(devicePixelRatio || 1, 2),
      dragRotate: false,
      pitchWithRotate: false,
    }));
    map.touchZoomRotate.disableRotation();
    map.addControl(new AttributionControl({ compact: true }), 'top-right');
    this.#d.add(() => map.remove());
    this.#ready = new Promise((resolve) => map.once('load', () => resolve()));

    const onTiles = (e: { sourceId?: string; tile?: unknown }) => {
      if (e.sourceId !== 'osm' || !e.tile) return;
      map.off('sourcedata', onTiles);
      useDetailedLand(map);
    };
    map.on('sourcedata', onTiles);
    map.on('moveend', () => this.events.onView());
    map.on('click', (e) => void this.#click(e));
    // Tile and source failures are expected offline. Log them without taking the app down.
    map.on('error', (e) => console.debug('map:', e.error?.message ?? e));
    const pointer = matchMedia('(hover: hover)').matches;
    if (pointer) {
      // Hit-testing reads back the rendered features: once per frame at most, and never while the map moves.
      let last: MapMouseEvent | undefined;
      map.on('mousemove', (e) => {
        if (!last) requestAnimationFrame(() => {
          const at = last!;
          last = undefined;
          if (!this.#d.disposed && !map.isMoving()) map.getCanvas().style.cursor = this.#nearest(at) ? 'pointer' : '';
        });
        last = e;
      });
    }
  }

  get zoom() {
    return this.#map.getZoom();
  }

  /** Box around what is really visible: not under the panel, and not past the globe's edge. */
  get bounds(): Bounds {
    const { clientWidth: w, clientHeight: hgt } = this.#map.getContainer();
    const { top, bottom, left, right } = this.#insets;
    const mid = this.#map.getCenter().lng;
    const lats: number[] = [];
    const lons: number[] = [];
    for (let i = 0; i <= 6; i++) {
      for (let j = 0; j <= 6; j++) {
        const x = left + ((w - left - right) * i) / 6;
        const y = top + ((hgt - top - bottom) * j) / 6;
        const at = this.#map.unproject([x, y]);
        const back = this.#map.project(at);
        if (Math.hypot(back.x - x, back.y - y) > 2) continue; // a miss lands on the horizon
        lats.push(at.lat);
        lons.push(mid + ((((at.lng - mid + 180) % 360) + 360) % 360) - 180);
      }
    }
    if (lats.length > 8) return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
    const b = this.#map.getBounds();
    return { south: Math.max(-90, b.getSouth()), north: Math.min(90, b.getNorth()), west: b.getWest(), east: b.getEast() };
  }

  async setCities(cities: CityAqi[]): Promise<void> {
    await this.#ready;
    const key = cities.map((c) => `${c.id}:${c.aqi}${c.measured ? 'm' : ''}`).join();
    if (this.#d.disposed || key === this.#shown) return;
    this.#shown = key;
    await this.#source('cities').setData({
      type: 'FeatureCollection',
      features: cities.map((c) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: { i: c.id, a: c.aqi, b: c.aqi, w: c.aqi, ...(c.measured && { m: 1 }) } })),
    });
  }

  /**
   * Hands the bytes to MapLibre's worker through a blob URL, so the UI thread never parses or
   * holds the features. Writes to one layer are serialised, and each URL is revoked after use.
   */
  setPoints(id: 'sensors' | 'stations', layer: PointLayer | null): Promise<void> {
    const next = (this.#writes.get(id) ?? Promise.resolve()).then(async () => {
      await this.#ready;
      if (this.#d.disposed) return;
      const src = this.#source(id);
      if (!layer) return void (await src.setData({ type: 'FeatureCollection', features: [] }));
      const blob = new Blob([layer.geojson], { type: 'application/geo+json' });
      const url = URL.createObjectURL(blob);
      let failed = false;
      const onError = (e: { sourceId?: string }) => {
        if (e.sourceId === id) failed = true;
      };
      this.#map.on('error', onError as never);
      try {
        await src.setData(url);
      } catch {
        failed = true;
      } finally {
        if (!this.#d.disposed) this.#map.off('error', onError as never);
        URL.revokeObjectURL(url);
      }
      // Opaque-origin pages (file://, sandboxed frames) can't read blob URLs across threads.
      if (failed && !this.#d.disposed) await src.setData(JSON.parse(await blob.text()));
    });
    this.#writes.set(id, next.catch(() => {}));
    return next;
  }

  async setVisible(id: LayerId, on: boolean): Promise<void> {
    await this.#ready;
    if (this.#d.disposed) return;
    for (const l of DATA_LAYERS[id]) this.#map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
  }

  /** Points carry both indices, so switching only repaints. */
  async setScale(scale: Scale): Promise<void> {
    this.#scale = scale;
    await this.#ready;
    if (this.#d.disposed) return;
    for (const layers of Object.values(DATA_LAYERS)) {
      for (const [part, kind, prop, v] of scaled(scale)) {
        const id = layers.find((l) => l.endsWith(part))!;
        if (kind === 'paint') this.#map.setPaintProperty(id, prop, v);
        else this.#map.setLayoutProperty(id, prop, v);
      }
    }
  }

  async highlightBand(band: number | null): Promise<void> {
    await this.#ready;
    if (this.#d.disposed) return;
    for (const l of Object.values(DATA_LAYERS).flat()) this.#map.setFilter(l, bandFilter(band, this.#scale));
  }

  select(at: LatLon | null, fly?: number): void {
    this.#marker?.remove();
    this.#marker = undefined;
    if (!at) return;
    this.#marker = new Marker({ element: h('div', { class: 'pin' }) }).setLngLat([at.lon, at.lat]).addTo(this.#map);
    const zoom = fly == null ? this.zoom : Math.max(fly, this.zoom);
    this.#map.easeTo({ center: [at.lon, at.lat], zoom, padding: this.#insets, duration: still() ? 0 : 700 });
  }

  /** Frames a whole country. False when it isn't in the bundled outlines. */
  showCountry(country: LatLon & { name: string }): boolean {
    const box = countryBox(country);
    const fit = box && this.#map.cameraForBounds(box, { padding: 12 });
    if (!fit) return false;
    // The US, Canada or Russia fits a phone only below region zoom, where its towns would never load
    this.#map.easeTo({ center: fit.center!, zoom: Math.max(fit.zoom!, REGION_MIN_ZOOM + 0.02), bearing: 0, padding: this.#insets, duration: still() ? 0 : 700 });
    return true;
  }

  setInsets(p: { top: number; bottom: number; left: number; right: number }): void {
    const first = !Object.values(this.#insets).some(Boolean);
    this.#insets = p;
    // In step with the sheet's own slide in style.css
    this.#map.easeTo({ padding: p, duration: first || still() ? 0 : 220 });
  }

  toggleGlobe(): boolean {
    const globe = this.#map.getProjection()?.type === 'globe';
    this.#map.setProjection({ type: globe ? 'mercator' : 'globe' });
    return !globe;
  }

  dispose(): void {
    this.select(null);
    this.#d.dispose();
  }

  #source = (id: LayerId) => this.#map.getSource(id) as GeoJSONSource;

  #nearest(e: MapMouseEvent): MapGeoJSONFeature | undefined {
    if (!this.#map.isStyleLoaded()) return undefined;
    const { x, y } = e.point;
    const box: [[number, number], [number, number]] = [[x - TOUCH_RADIUS, y - TOUCH_RADIUS], [x + TOUCH_RADIUS, y + TOUCH_RADIUS]];
    const dist = (f: MapGeoJSONFeature) => {
      const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates as [number, number];
      const p = this.#map.project([lon, lat]);
      return (p.x - x) ** 2 + (p.y - y) ** 2;
    };
    return this.#map
      .queryRenderedFeatures(box, { layers: Object.values(DATA_LAYERS).map((l) => l[0]!) })
      .sort((a, b) => dist(a) - dist(b))[0];
  }

  async #click(e: MapMouseEvent): Promise<void> {
    const f = this.#nearest(e);
    if (!f) {
      const p = e.lngLat.wrap();
      return this.events.onPick({ layer: null, at: { lat: p.lat, lon: p.lng }, props: {} });
    }
    const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates as [number, number];
    if (f.properties.cluster) {
      const zoom = await this.#source(f.source as LayerId).getClusterExpansionZoom(f.properties.cluster_id).catch(() => this.zoom + 2);
      if (!this.#d.disposed) this.#map.easeTo({ center: [lon, lat], zoom: Math.min(zoom + 0.2, 15) });
      return;
    }
    this.events.onPick({ layer: f.source as LayerId, at: { lat, lon }, props: f.properties });
  }
}
