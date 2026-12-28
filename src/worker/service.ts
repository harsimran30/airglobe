import cityRows from '../data/cities.json';
import placesText from '../data/places.txt?raw';
import type { ScaleId } from '../core/aqi';
import { ApiError } from '../core/errors';
import { packRows, toLayer, type GroundPoint } from '../core/ground';
import { HttpClient } from '../core/http';
import { LruCache } from '../core/lru';
import { measuredNear, type LiveRows } from '../core/measured';
import { inside, PlaceIndex, widen } from '../core/places';
import type { Bounds, CitiesResult, CityAqi, LatLon, Nearby, ParsedLayer, Place, PointDetail, PointLayer, RegionResult, StationDetail } from '../core/types';
import { fetchAqiMatrix, fetchPoint, matrixHour, OPEN_METEO_LIMITS, searchPlaces, type AqiMatrix } from '../providers/openMeteo';
import { fetchOpenAq, OPENAQ_LIMITS } from '../providers/openaq';
import { fetchSensors, SENSOR_LIMITS } from '../providers/sensorCommunity';
import { fetchStation, fetchStations, WAQI_LIMITS } from '../providers/waqi';

const HOUR = 3_600_000;
const MATRIX_KEY = `cities:v3:${cityRows.length}`;
/** Refetch after this long even though the horizon is 13 h, to pick up new model runs. */
/** Degrees. The model's finest cell is 0.1°. */
const SAME_CELL = 0.05;
const MATRIX_MAX_AGE = 6 * HOUR;
/** Floor between full refetches, so a wrong device clock can't burn the daily quota. */
const REFETCH_GAP = 30 * 60_000;
const REFETCH_GAP_PARTIAL = 5 * 60_000;
/** The feed is rebuilt hourly; checking more often than this would only re-download it. */
const OPENAQ_TTL = 10 * 60_000;

export interface Store {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<unknown>;
}

const isMatrix = (v: unknown): v is AqiMatrix =>
  typeof v === 'object' && v !== null && [(v as AqiMatrix).values, (v as AqiMatrix).india].every((a) => a instanceof Int16Array && a.length === cityRows.length * (v as AqiMatrix).hours);

/** One place's 13-hour forecast. */
type Row = Pick<AqiMatrix, 'start' | 'hours' | 'values' | 'india'>;
const plane = (m: Row, scale: ScaleId): Int16Array => (scale === 'us' ? m.values : m.india);

const isAborted = (s: AbortSignal | undefined) => s?.aborted ?? false;

/** All network, parsing and caching. Runs in the data worker, and directly in tests. */
export class DataService {
  readonly #air: HttpClient;
  readonly #geo: HttpClient;
  readonly #sensors: HttpClient;
  readonly #waqi: HttpClient;
  readonly #openaq: HttpClient;
  readonly #points = new LruCache<PointDetail>(60, 30 * 60_000);
  readonly #searches = new LruCache<Place[]>(50, 24 * HOUR);
  readonly #regionRows = new LruCache<Row>(4000, MATRIX_MAX_AGE);
  #places: PlaceIndex | undefined;
  #stationRows: Float64Array | null = null;
  #communityRows: Float64Array | null = null;
  #openaqLast: { at: number; points: GroundPoint[]; official: Float64Array; sensors: Float64Array } | undefined;
  #openaqLoad: Promise<GroundPoint[]> | undefined;
  #matrix: AqiMatrix | undefined;
  #matrixLoad: Promise<AqiMatrix> | undefined;
  #nextFetchAt = 0;

  constructor(
    private readonly store: Store,
    fetchFn?: typeof fetch,
  ) {
    this.#air = new HttpClient('Open-Meteo', OPEN_METEO_LIMITS, fetchFn);
    this.#geo = new HttpClient('Open-Meteo search', { maxConcurrent: 1, capacity: 20, refillPerSec: 4 }, fetchFn);
    this.#sensors = new HttpClient('Sensor.Community', SENSOR_LIMITS, fetchFn);
    this.#waqi = new HttpClient('WAQI', WAQI_LIMITS, fetchFn);
    this.#openaq = new HttpClient('OpenAQ', OPENAQ_LIMITS, fetchFn);
  }

  async cities(scale: ScaleId = 'us'): Promise<CitiesResult> {
    const m = await this.#loadMatrix();
    const h = Math.max(0, matrixHour(m, Date.now()));
    const cities: CityAqi[] = [];
    cityRows.forEach((row, id) => {
      const [name, cc, lat, lon] = row as [string, string, number, number];
      const aqi = plane(m, scale)[id * m.hours + h]!;
      if (aqi >= 0) cities.push({ id, name, cc, lat, lon, aqi });
    });
    return { cities, at: m.start + h * HOUR, missing: cityRows.length - cities.length };
  }

  /** Current AQI for a handful of the user's own places, measured where possible. */
  async now(places: LatLon[], scale: ScaleId = 'us', signal?: AbortSignal): Promise<(number | null)[]> {
    if (!places.length) return [];
    const [m] = await Promise.all([fetchAqiMatrix(this.#air, places, { priority: 1, ...(signal && { signal }) }), this.#loadOpenAq().catch(() => null)]);
    const h = matrixHour(m, Date.now());
    return places.map((p, i) => {
      const v = h < 0 ? -1 : plane(m, scale)[i * m.hours + h]!;
      return measuredNear(p, this.#live(), Date.now(), scale)?.aqi ?? (v < 0 ? null : v);
    });
  }

  /** For a place opened on its own, before the map has loaded anything around it. */
  async nearby(at: LatLon, scale: ScaleId = 'us'): Promise<Nearby> {
    await this.#loadOpenAq();
    this.#places ??= new PlaceIndex(placesText);
    return { live: measuredNear(at, this.#live(), Date.now(), scale), town: this.#places.nearest(at) };
  }

  /**
   * Cities for the current view: a fresh nearby measurement where there is one, else the model.
   * Only places with neither a reading nor a recent forecast cost a request, so panning back is free.
   * `quick` answers from memory alone, and counts what it lacks as `missing`.
   */
  async region(bounds: Bounds, zoom: number, use: { stations: boolean; sensors: boolean; scale?: ScaleId; quick?: boolean; margin?: number }, signal?: AbortSignal): Promise<RegionResult> {
    const scale = use.scale ?? 'us';
    this.#places ??= new PlaceIndex(placesText);
    const now = Date.now();
    // The margin lets a short pan reveal dots instead of gaps, but only with what is known: it is never worth a request.
    const picked = this.#places.pick(bounds, zoom, use.margin ? widen(bounds, use.margin) : undefined);
    const inView = (p: LatLon) => inside(bounds, p.lat, p.lon);
    const rows = new Map<number, Row>();
    for (const p of picked) {
      const row = this.#regionRows.get(String(p.id)) ?? this.#worldRow(p);
      if (row && matrixHour(row, now) >= 0) rows.set(p.id, row);
    }
    const { official, sensors } = this.#live();
    const rowsInUse = { official: use.sensors ? official : null, waqi: use.stations ? this.#stationRows : null, sensors: use.sensors ? sensors : [] };
    const live = new Map(picked.map((p) => [p.id, measuredNear(p, rowsInUse, now, scale)]));
    const wanted = picked.filter((p) => !rows.has(p.id) && !live.get(p.id) && inView(p));
    let failure: unknown;
    if (wanted.length && !use.quick) {
      try {
        const m = await fetchAqiMatrix(this.#air, wanted, { priority: 1, ...(signal && { signal }) });
        wanted.forEach((p, i) => {
          const cut = (a: Int16Array) => a.slice(i * m.hours, (i + 1) * m.hours);
          const row = { start: m.start, hours: m.hours, values: cut(m.values), india: cut(m.india) };
          if (row.values[0]! < 0) return;
          rows.set(p.id, row);
          this.#regionRows.set(String(p.id), row);
        });
      } catch (e) {
        failure = e;
      }
    }
    const cities: CityAqi[] = [];
    for (const p of picked) {
      const reading = live.get(p.id);
      const row = rows.get(p.id);
      const modelled = row ? plane(row, scale)[Math.max(0, matrixHour(row, now))]! : -1;
      if (reading) {
        const { aqi, other: _, ...measured } = reading;
        cities.push({ ...p, aqi, measured });
      } else if (modelled >= 0) cities.push({ ...p, aqi: modelled });
    }
    if (failure && (isAborted(signal) || !cities.length)) throw failure;
    return { cities, at: Math.floor(now / HOUR) * HOUR, missing: picked.filter(inView).length - cities.filter(inView).length };
  }

  /**
   * Every live instrument: OpenAQ worldwide, plus Sensor.Community when `dense`. That second file is
   * 4 MB and mostly European, so it waits until the map is close enough to draw it.
   */
  async sensors(dense: boolean, signal?: AbortSignal): Promise<PointLayer> {
    const o = signal ? { signal } : {};
    const [openaq, community] = await Promise.allSettled([this.#loadOpenAq(), dense ? fetchSensors(this.#sensors, o) : Promise.resolve([])]);
    const failures = [openaq, community].flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    const points = [openaq, community].flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    if (failures.length && !points.length) throw failures[0];
    if (dense && community.status === 'fulfilled') this.#communityRows = packRows(community.value, false);
    return { ...toLayer(points), failed: failures.map((e) => (e instanceof ApiError ? e.message : String(e))) };
  }

  async stations(bounds: Bounds, token: string, signal?: AbortSignal): Promise<PointLayer> {
    const { rows, ...layer }: ParsedLayer = await fetchStations(this.#waqi, bounds, token, signal ? { signal } : {});
    if (!isAborted(signal)) this.#stationRows = rows;
    return layer;
  }

  station(uid: number, token: string, signal?: AbortSignal): Promise<StationDetail> {
    return fetchStation(this.#waqi, uid, token, { priority: 2, ...(signal && { signal }) });
  }

  async point(at: LatLon, scale: ScaleId = 'us', signal?: AbortSignal): Promise<PointDetail> {
    // The finest model cell is 0.1°, so 0.05° keys never merge places that would differ.
    const snap = (n: number) => +(Math.round(n * 20) / 20).toFixed(2);
    const key = `${snap(at.lat)},${snap(at.lon)},${Math.floor(Date.now() / HOUR)},${scale}`;
    const hit = this.#points.get(key);
    if (hit) return hit;
    const detail = await fetchPoint(this.#air, { lat: snap(at.lat), lon: snap(at.lon) }, scale, { priority: 2, ...(signal && { signal }) });
    if (!isAborted(signal)) this.#points.set(key, detail);
    return detail;
  }

  async search(query: string, signal?: AbortSignal): Promise<Place[]> {
    const key = query.trim().toLowerCase();
    if (key.length < 2) return [];
    const hit = this.#searches.get(key);
    if (hit) return hit;
    const places = await searchPlaces(this.#geo, key, { priority: 2, timeoutMs: 8_000, ...(signal && { signal }) });
    this.#searches.set(key, places);
    return places;
  }

  /** Several callers may want this at once; they share one download, so none of them may cancel it. */
  #loadOpenAq(): Promise<GroundPoint[]> {
    const last = this.#openaqLast;
    if (last && Date.now() - last.at < OPENAQ_TTL) return Promise.resolve(last.points);
    this.#openaqLoad ??= fetchOpenAq(this.#openaq)
      .then((points) => {
        this.#openaqLast = { at: Date.now(), points, official: packRows(points, true), sensors: packRows(points, false) };
        return points;
      })
      .finally(() => (this.#openaqLoad = undefined));
    return this.#openaqLoad;
  }

  /** The world sample already covers most big cities, and Open-Meteo allows 600 places a minute, so never ask twice. */
  #worldRow(p: LatLon): Row | undefined {
    const m = this.#matrix;
    if (!m) return undefined;
    const i = cityRows.findIndex((r) => Math.abs((r[2] as number) - p.lat) < SAME_CELL && Math.abs((r[3] as number) - p.lon) < SAME_CELL);
    const cut = (a: Int16Array) => a.subarray(i * m.hours, (i + 1) * m.hours);
    return i < 0 || m.values[i * m.hours]! < 0 ? undefined : { start: m.start, hours: m.hours, values: cut(m.values), india: cut(m.india) };
  }

  #live(): LiveRows {
    return { official: this.#openaqLast?.official ?? null, waqi: null, sensors: [this.#openaqLast?.sensors ?? null, this.#communityRows] };
  }

  dispose(): void {
    for (const c of [this.#air, this.#geo, this.#sensors, this.#waqi, this.#openaq]) c.dispose();
    this.#points.clear();
    this.#searches.clear();
    this.#regionRows.clear();
    this.#stationRows = this.#communityRows = null;
    this.#openaqLast = undefined;
    this.#places = undefined;
    this.#matrix = undefined;
  }

  async #loadMatrix(): Promise<AqiMatrix> {
    if (!this.#matrix) {
      const saved = await this.store.get(MATRIX_KEY);
      if (isMatrix(saved)) this.#matrix ??= saved;
    }
    const now = Date.now();
    const have = this.#matrix;
    const covers = have != null && matrixHour(have, now) >= 0;
    if (have && (now < this.#nextFetchAt || (covers && have.complete && now - have.start < MATRIX_MAX_AGE))) return have;
    this.#matrixLoad ??= this.#refreshMatrix().finally(() => (this.#matrixLoad = undefined));
    try {
      return await this.#matrixLoad;
    } catch (e) {
      if (have && covers) return have; // an older forecast for this hour beats an empty map
      throw e;
    }
  }

  async #refreshMatrix(): Promise<AqiMatrix> {
    const places = cityRows.map((r) => ({ lat: r[2] as number, lon: r[3] as number }));
    const m = await fetchAqiMatrix(this.#air, places);
    this.#matrix = m;
    this.#nextFetchAt = Date.now() + (m.complete ? REFETCH_GAP : REFETCH_GAP_PARTIAL);
    if (m.complete) void this.store.set(MATRIX_KEY, m);
    return m;
  }
}
