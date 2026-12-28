import { SCALES, type ScaleId } from './core/aqi';
import { ApiError, isAbort } from './core/errors';
import { Disposer, Poller } from './core/lifecycle';
import { fromHash, toHash, type LinkedPlace } from './core/link';
import { inside, widen } from './core/places';
import type { Bounds, CitiesResult, CityAqi, LatLon } from './core/types';
import { detail, type DetailState } from './ui/detail';
import { countryName, h, icon, ICONS, storage } from './ui/dom';
import { createMap, noMap, type Hit, type MapSurface } from './ui/map';
import { REGION_MIN_ZOOM, SENSOR_MIN_ZOOM, STATION_MIN_ZOOM, type LayerId } from './ui/mapStyle';
import { overview, type OverviewState, type SavedPlace } from './ui/overview';
import { mountSearch } from './ui/search';
import { Sheet } from './ui/sheet';
import type { WorkerClient } from './worker/client';

export type DataSource = Pick<WorkerClient, 'call' | 'dispose'>;

const MIN = 60_000;
const SAVED_MAX = 20;
const KEY = { layers: 'aqi.layers', saved: 'aqi.saved', token: 'aqi.waqiToken', scale: 'aqi.scale', home: 'aqi.home' };
/** Until the user picks one: India's own scale in India, the US one, which most apps use, elsewhere. */
const defaultScale = (): ScaleId => (/^Asia\/(Kolkata|Calcutta)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone) ? 'in' : 'us');
const same = (a: LatLon, b: LatLon) => Math.abs(a.lat - b.lat) < 0.01 && Math.abs(a.lon - b.lon) < 0.01;
const contains = (a: Bounds, b: Bounds) => a.south <= b.south && a.north >= b.north && a.west <= b.west && a.east >= b.east;

type PlaceBase = Omit<DetailState, 'loading' | 'errors' | 'saved' | 'home' | 'scale'>;
interface OpenOptions {
  /** WAQI station with its own detail feed. */
  uid?: number | undefined;
  /** Zoom to fly to. */
  fly?: number | undefined;
  /** A bare coordinate, to be named after the nearest town. */
  unnamed?: boolean;
}

export class App {
  readonly #d = new Disposer();
  readonly #map: MapSurface;
  readonly #sheet: Sheet;
  readonly #body: HTMLElement;
  readonly #chips = {} as Record<LayerId, HTMLButtonElement>;
  readonly #status: HTMLElement;
  readonly #pollers: Record<'cities' | 'region' | 'sensors' | 'stations' | 'detail', Poller>;

  #view: OverviewState;
  #detail: DetailState | null = null;
  #detailCtl: AbortController | undefined;
  #detailAt = 0;
  #reload: (() => Promise<void>) | undefined;
  #home: LinkedPlace | null;
  #layers: Record<LayerId, boolean>;
  #token: string;
  #sensorsAt = 0;
  #sensorCount = 0;
  #sensorsDense = false;
  #stationsCtl: AbortController | undefined;
  #regionCtl: AbortController | undefined;
  #stationsFor: { bounds: Bounds; zoom: number; at: number } | undefined;
  /** Places on the map at region zoom: the view plus a margin, so a short pan reveals dots instead of gaps. */
  #around: CityAqi[] = [];
  #viewTimer: ReturnType<typeof setTimeout> | undefined;
  /** The token form is open: background refreshes must not redraw over it. */
  #asking = false;
  #problems = new Map<string, string>();

  constructor(root: HTMLElement, private readonly data: DataSource) {
    this.#layers = { cities: true, sensors: true, stations: false, ...storage.get<object>(KEY.layers, {}) };
    this.#token = storage.get(KEY.token, '');
    if (!this.#token) this.#layers.stations = false;
    this.#home = storage.get<LinkedPlace | null>(KEY.home, null);
    const scale = storage.get<ScaleId>(KEY.scale, defaultScale());
    this.#view = { scale: scale in SCALES ? scale : 'us', cities: null, region: null, checked: null, searched: null, canAddStations: !this.#token && scale === 'us', error: null, tab: 'worst', band: null, saved: storage.get<SavedPlace[]>(KEY.saved, []) };

    const mapEl = h('div', { id: 'map' });
    const search = h('div', { class: 'search' });
    const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Map layers' });
    const tools = h('div', { class: 'tools' });
    const panel = h('aside', { id: 'panel', 'aria-label': 'Air quality details' });
    this.#status = h('p', { class: 'status', role: 'status' });
    this.#body = h('div', { class: 'body' });
    panel.append(this.#body);
    root.append(mapEl, h('header', {}, search, chips, this.#status), tools, panel);
    this.#d.add(() => root.replaceChildren());

    this.#map = createMap(mapEl, this.#scale, { onPick: (hit) => this.#pick(hit), onView: () => this.#viewChanged() });
    this.#d.add(() => this.#map.dispose());
    this.#sheet = new Sheet(panel, this.#d, () => this.#inset());

    mountSearch(search, this.#d, (q, s) => this.data.call('search', [q], s), (p) => {
      if (p.country && this.#map.showCountry(p)) {
        this.#view = { ...this.#view, tab: 'worst', searched: p.cc ?? null };
        return this.#closeDetail();
      }
      this.#openPlace({ ...p }, 8);
    });
    for (const [id, name] of [['cities', 'Cities'], ['sensors', 'Sensors'], ['stations', 'WAQI']] as const) {
      this.#chips[id] = h('button', { type: 'button', onclick: () => this.#toggleLayer(id) }, name);
      chips.append(this.#chips[id]);
    }
    if ('geolocation' in navigator) tools.append(h('button', { type: 'button', class: 'round', 'aria-label': 'Air where I am', onclick: () => this.#locate() }, icon(ICONS.locate)));
    tools.append(h('button', { type: 'button', class: 'round', 'aria-label': 'Switch between globe and flat map', onclick: () => this.#map.toggleGlobe() }, icon(ICONS.globe)));

    this.#pollers = {
      cities: new Poller(() => this.#loadCities(), 10 * MIN),
      region: new Poller(() => this.#loadRegion(), 5 * MIN),
      sensors: new Poller(() => this.#loadSensors(), 5 * MIN),
      stations: new Poller(() => this.#loadStations(true), 10 * MIN),
      detail: new Poller(async () => {
        if (this.#detail && Date.now() - this.#detailAt > 4 * MIN) await this.#reload?.();
      }, 5 * MIN),
    };
    const idle = () => {
      const paused = document.hidden || !navigator.onLine;
      for (const p of Object.values(this.#pollers)) p.setPaused(paused);
      this.#problem('offline', navigator.onLine ? null : 'You are offline. Showing the last data loaded.');
    };
    this.#d.listen(document, 'visibilitychange', idle);
    this.#d.listen(window, 'online', idle);
    this.#d.listen(window, 'offline', idle);
    this.#d.listen(window, 'hashchange', () => this.#openLink());
    this.#d.listen(window, 'resize', () => this.#inset());
    this.#d.add(() => {
      for (const p of Object.values(this.#pollers)) p.stop();
      clearTimeout(this.#viewTimer);
      this.#detailCtl?.abort();
      this.#stationsCtl?.abort();
      this.#regionCtl?.abort();
    });

    for (const p of Object.values(this.#pollers)) p.start();
    idle();
    this.#syncLayers();
    this.#render();
    this.#inset();
    if (this.#map === noMap) {
      root.classList.add('no-map');
      this.#sheet.set('full');
    }
    if (!this.#openLink() && this.#home) this.#openPlace(this.#home, 8);
  }

  dispose(): void {
    this.#d.dispose();
    this.data.dispose();
  }

  // ---- loading -------------------------------------------------------------------------------

  async #loadCities(): Promise<void> {
    try {
      const result: CitiesResult = await this.data.call('cities', [this.#view.scale]);
      if (this.#d.disposed) return;
      this.#view = { ...this.#view, cities: result, error: null };
      if (result.snapshot) this.#problem('preview', 'Frozen preview. It does not refresh.');
      this.#problem('cities', result.missing > 45 ? `${result.missing} cities did not load. Retrying soon.` : null);
      if (!this.#view.region) await this.#map.setCities(result.cities);
    } catch (e) {
      if (isAbort(e)) return;
      this.#view = { ...this.#view, error: message(e) };
      this.#problem('cities', message(e));
    }
    if (!this.#detail) this.#render();
    await this.#loadSaved();
  }

  /** Every city that fits in view once zoomed in to a region. Zoomed out, the world sample comes back. */
  async #loadRegion(): Promise<void> {
    this.#regionCtl?.abort();
    if (this.#map.zoom < REGION_MIN_ZOOM || !this.#layers.cities) {
      if (!this.#view.region) return;
      this.#view = { ...this.#view, region: null };
      this.#around = [];
      this.#problem('region', null);
      if (!this.#detail) this.#render();
      return this.#map.setCities(this.#view.cities?.cities ?? []);
    }
    const ctl = (this.#regionCtl = new AbortController());
    const { sensors } = this.#layers;
    const scale = this.#view.scale;
    try {
      const view = this.#map.bounds;
      const ask = (quick: boolean) => this.data.call('region', [view, this.#map.zoom, { stations: this.#waqiOn, sensors, scale, quick, margin: 0.2 }], ctl.signal);
      let region = await ask(true);
      if (ctl.signal.aborted) return;
      if (region.missing) {
        // Show what is known at once, among the dots already there. The rest needs the network.
        const known = new Set(region.cities.map((c) => c.id));
        if (known.size) await this.#map.setCities([...region.cities, ...this.#around.filter((c) => !known.has(c.id))]);
        region = await ask(false);
        if (ctl.signal.aborted) return;
      }
      this.#around = region.cities;
      this.#view = { ...this.#view, region: { ...region, cities: region.cities.filter((c) => inside(view, c.lat, c.lon)) } };
      this.#problem('region', region.missing ? `${region.missing} places in view did not load. Retrying soon.` : null);
      if (!this.#detail) this.#render();
      await this.#map.setCities(region.cities);
    } catch (e) {
      if (!isAbort(e)) this.#problem('region', message(e));
    }
  }

  async #loadSaved(): Promise<void> {
    const saved = this.#view.saved;
    if (!saved.length || this.#view.cities?.snapshot) return;
    const aqi = await this.data.call('now', [saved.map(({ lat, lon }) => ({ lat, lon })), this.#view.scale]).catch(() => null);
    if (!aqi || this.#d.disposed || this.#view.saved !== saved) return; // list changed meanwhile
    this.#view = { ...this.#view, saved: saved.map((p, i) => ({ ...p, aqi: aqi[i] ?? null })) };
    if (!this.#detail && this.#view.tab === 'saved') this.#render();
  }

  /** Monitors worldwide from region zoom; closer in, the 4 MB citizen file joins them. */
  async #loadSensors(): Promise<void> {
    if (!this.#sensorsDue()) return;
    const dense = this.#map.zoom >= SENSOR_MIN_ZOOM;
    this.#sensorsAt = Date.now();
    this.#sensorsDense = dense;
    try {
      const layer = await this.data.call('sensors', [dense]);
      if (!this.#layers.sensors) return; // switched off meanwhile
      this.#sensorCount = layer.count;
      this.#view = { ...this.#view, checked: { at: Date.now(), newest: layer.at } };
      this.#problem('sensors', layer.failed?.length ? `${layer.failed.join('. ')}. Retrying in a few minutes.` : null);
      await this.#map.setPoints('sensors', layer);
      void this.#loadRegion();
    } catch (e) {
      this.#sensorsAt = 0;
      if (!isAbort(e)) this.#problem('sensors', message(e));
    }
    this.#syncChips();
  }

  #sensorsDue(): boolean {
    const zoom = this.#map.zoom;
    if (!this.#layers.sensors || zoom < REGION_MIN_ZOOM) return false;
    return Date.now() - this.#sensorsAt >= 4.5 * MIN || (zoom >= SENSOR_MIN_ZOOM && !this.#sensorsDense);
  }

  async #loadStations(force = false): Promise<void> {
    const zoom = this.#map.zoom;
    if (!this.#waqiOn || !this.#token || zoom < STATION_MIN_ZOOM) return;
    const view = this.#map.bounds;
    const last = this.#stationsFor;
    if (!force && last && contains(last.bounds, view) && zoom < last.zoom + 2 && Date.now() - last.at < 10 * MIN) return;
    const bounds = widen(view, 0.25);
    this.#stationsCtl?.abort();
    const ctl = (this.#stationsCtl = new AbortController());
    try {
      const layer = await this.data.call('stations', [bounds, this.#token], ctl.signal);
      if (ctl.signal.aborted) return;
      await this.#map.setPoints('stations', layer);
      this.#stationsFor = { bounds, zoom, at: Date.now() };
      this.#problem('stations', null);
      void this.#loadRegion();
    } catch (e) {
      if (isAbort(e)) return;
      if (e instanceof ApiError && e.kind === 'auth') return this.#rejectToken();
      this.#problem('stations', message(e));
    }
  }

  #viewChanged(): void {
    clearTimeout(this.#viewTimer);
    this.#viewTimer = setTimeout(() => {
      void this.#loadRegion();
      void this.#loadStations();
      if (this.#sensorsDue()) this.#pollers.sensors.kick();
      this.#syncChips();
    }, 150);
  }

  // ---- layers --------------------------------------------------------------------------------

  get #scale() {
    return SCALES[this.#view.scale];
  }

  /** WAQI publishes US index values and no concentrations, so they can't be shown on another scale. */
  get #waqiOn(): boolean {
    return this.#layers.stations && this.#view.scale === 'us';
  }

  #setScale(scale: ScaleId): void {
    if (scale === this.#view.scale) return;
    storage.set(KEY.scale, scale);
    this.#view = { ...this.#view, scale, band: null, canAddStations: !this.#token && scale === 'us', saved: this.#view.saved.map(({ aqi: _, ...p }) => p) };
    void this.#map.setScale(this.#scale);
    void this.#map.highlightBand(null);
    this.#syncLayers();
    // Both answer from data already in the worker
    this.#pollers.cities.kick();
    void this.#loadRegion();
    void this.#loadStations();
  }

  #toggleLayer(id: LayerId): void {
    if (id === 'stations' && this.#view.scale !== 'us') return this.#flash('stations', 'WAQI only publishes the US index. Switch to US AQI to use it.');
    if (id === 'stations' && !this.#token) return this.#askToken();
    this.#layers = { ...this.#layers, [id]: !this.#layers[id] };
    storage.set(KEY.layers, this.#layers);
    this.#syncLayers();
    if (!this.#layers[id]) {
      // Free the features, not just hide them.
      if (id === 'sensors') this.#sensorsAt = 0;
      if (id === 'stations') this.#stationsFor = undefined;
      if (id !== 'cities') void this.#map.setPoints(id, null);
      this.#problem(id, null);
    }
    this.#viewChanged();
  }

  #syncLayers(): void {
    for (const id of Object.keys(this.#layers) as LayerId[]) void this.#map.setVisible(id, id === 'stations' ? this.#waqiOn : this.#layers[id]);
    this.#syncChips();
  }

  #syncChips(): void {
    for (const [id, chip] of Object.entries(this.#chips) as [LayerId, HTMLButtonElement][]) chip.setAttribute('aria-pressed', String(id === 'stations' ? this.#waqiOn : this.#layers[id]));
    const far = this.#layers.sensors && this.#map.zoom < SENSOR_MIN_ZOOM;
    this.#chips.sensors.textContent = far ? 'Sensors: zoom in' : this.#sensorsAt && this.#layers.sensors && this.#sensorCount ? `Sensors ${this.#sensorCount.toLocaleString('en')}` : 'Sensors';
  }

  #askToken(error = ''): void {
    const input = h('input', { id: 'token', type: 'password', autocomplete: 'off', placeholder: 'Paste your WAQI token', 'aria-label': 'WAQI token' });
    this.#closeDetail(false);
    this.#asking = true;
    this.#body.replaceChildren(
      h(
        'section',
        { class: 'overview' },
        h('h1', {}, 'Add WAQI stations'),
        error && h('p', { class: 'error', role: 'alert' }, error),
        h('p', {}, 'The map already shows monitors from OpenAQ. The World Air Quality Index project has more, and needs a free personal token.'),
        h('p', {}, h('a', { href: 'https://aqicn.org/data-platform/token/', target: '_blank', rel: 'noopener noreferrer' }, 'Get a token from aqicn.org')),
        h(
          'form',
          {
            onsubmit: (e: Event) => {
              e.preventDefault();
              const token = input.value.trim();
              if (!token) return;
              this.#asking = false;
              this.#token = token;
              storage.set(KEY.token, token);
              this.#view = { ...this.#view, canAddStations: false };
              this.#layers.stations = false;
              this.#toggleLayer('stations');
              this.#render();
            },
          },
          input,
          h('button', { type: 'submit', class: 'button' }, 'Show stations'),
        ),
        h('p', { class: 'muted' }, 'It stays in this browser and is sent only to api.waqi.info.'),
        h('button', { type: 'button', class: 'button quiet', onclick: () => ((this.#asking = false), this.#render()) }, 'Not now'),
      ),
    );
    this.#sheet.set('half');
  }

  #rejectToken(): void {
    this.#token = '';
    storage.set(KEY.token, '');
    this.#view = { ...this.#view, canAddStations: this.#view.scale === 'us' };
    this.#layers = { ...this.#layers, stations: false };
    storage.set(KEY.layers, this.#layers);
    this.#syncLayers();
    this.#askToken('WAQI did not accept that token. Check it and paste it again.');
  }

  // ---- detail --------------------------------------------------------------------------------

  #pick(hit: Hit): void {
    const p = hit.props;
    if (hit.layer === 'sensors') return this.#open({ ...hit.at, kind: p.m ? 'station' : 'sensor', title: p.n || `Sensor ${p.i}`, region: p.p || coords(hit.at), aqi: this.#view.scale === 'us' ? p.a : p.b, other: this.#view.scale === 'us' ? p.b : p.a, at: p.t, sensor: { id: p.i, pm25: p.f ?? null, pm10: p.c ?? null } });
    if (hit.layer === 'stations') return this.#open({ ...hit.at, kind: 'station', title: p.n || 'Station', region: '', aqi: p.a, at: p.t || null }, { uid: p.i });
    const city = hit.layer === 'cities' ? this.#shown.find((c) => c.id === p.i) : undefined;
    if (city) this.#openPlace({ ...city, region: countryName(city.cc) });
    else this.#openPlace({ ...hit.at, name: 'Chosen point', region: coords(hit.at) }, undefined, true);
  }

  /** What the map is showing right now: the region's cities, or the world sample. */
  get #shown(): CityAqi[] {
    return this.#view.region ? this.#around : (this.#view.cities?.cities ?? []);
  }

  #openPlace(p: LatLon & { name: string; region: string }, fly?: number, unnamed = false): void {
    if (fly != null) this.#view = { ...this.#view, searched: null };
    const known = this.#shown.find((c) => same(c, p));
    const live = known?.measured;
    const kind = live ? (live.by === 'station' ? 'station' : 'sensors') : 'model';
    this.#open(
      { lat: p.lat, lon: p.lon, kind, title: p.name, region: p.region, aqi: known?.aqi ?? null, at: live?.at ?? null, ...(live && { near: live }) },
      { uid: live?.by === 'station' ? live.uid : undefined, fly, unnamed },
    );
  }

  /** Opens the place in the address bar, if there is one. */
  #openLink(): boolean {
    const p = fromHash(location.hash);
    if (p) this.#openPlace(p, 8);
    return p != null;
  }

  #setHash(hash: string): void {
    try {
      history.replaceState(null, '', hash || location.pathname + location.search);
    } catch {
      // Some sandboxed frames forbid it. Only the shareable address is lost.
    }
  }

  #open(base: PlaceBase, o: OpenOptions = {}): void {
    this.#asking = false;
    this.#detail = { ...base, loading: true, errors: [], saved: this.#view.saved.some((s) => same(s, base)), home: this.#home != null && same(this.#home, base), scale: this.#view.scale };
    this.#reload = () => this.#loadDetail(base, o);
    if (this.#sheet.snap === 'peek') this.#sheet.set('half');
    this.#map.select(base, o.fly);
    this.#body.scrollTop = 0;
    this.#setHash(toHash({ lat: base.lat, lon: base.lon, name: base.title, region: base.region }));
    this.#render();
    void this.#reload();
  }

  /** Also run by a poller, so a place left open keeps up. Old values stay on screen until new ones arrive. */
  async #loadDetail(base: PlaceBase, { uid, unnamed }: OpenOptions): Promise<void> {
    this.#detailCtl?.abort();
    const ctl = (this.#detailCtl = new AbortController());
    this.#detailAt = Date.now();
    const errors: string[] = [];
    const scale = this.#view.scale;
    const at = { lat: base.lat, lon: base.lon };
    const update = (patch: (d: DetailState) => Partial<DetailState>) => {
      if (ctl.signal.aborted || !this.#detail) return;
      this.#detail = { ...this.#detail, ...patch(this.#detail) };
      this.#render();
    };
    const fail = (e: unknown) => {
      if (isAbort(e)) return;
      errors.push(message(e));
      update(() => ({ errors: [...errors] }));
    };
    const jobs = [this.data.call('point', [at, scale], ctl.signal).then((model) => update((d) => ({ model, ...(d.kind === 'model' && { aqi: model.aqi, other: model.other, at: model.at }) })), fail)];
    if (uid != null) {
      jobs.push(this.data.call('station', [uid, this.#token], ctl.signal).then((station) => update((d) => ({ station, title: d.near ? d.title : station.name, aqi: station.aqi ?? d.aqi, at: station.at ?? d.at })), fail));
    } else if (!base.sensor) {
      jobs.push(
        this.data.call('nearby', [at, scale], ctl.signal).then(({ live, town }) => {
          if (unnamed && town && !ctl.signal.aborted) this.#setHash(toHash({ ...at, name: `Near ${town.name}`, region: countryName(town.cc) }));
          update((d) => {
            const name = unnamed && town ? { title: `Near ${town.name}`, region: countryName(town.cc) } : {};
            if (!live) return { ...name, near: undefined, kind: 'model' as const, ...(d.kind !== 'model' && { aqi: d.model?.aqi ?? null, other: d.model?.other, at: d.model?.at ?? null }) };
            const { aqi, other, ...near } = live;
            return { ...name, near, aqi, other, at: near.at, kind: near.by };
          });
        }, fail),
      );
    }
    await Promise.all(jobs);
    update(() => ({ loading: false, errors }));
  }

  #closeDetail(render = true): void {
    this.#asking = false;
    this.#detailCtl?.abort();
    this.#detail = null;
    this.#setHash('');
    this.#map.select(null);
    if (render) this.#render();
  }

  #toggleSaved(): void {
    const d = this.#detail;
    if (!d) return;
    const others = this.#view.saved.filter((s) => !same(s, d));
    const saved = d.saved ? others : [{ name: d.title, region: d.region, lat: d.lat, lon: d.lon, aqi: d.aqi }, ...others].slice(0, SAVED_MAX);
    this.#view = { ...this.#view, saved };
    storage.set(KEY.saved, saved.map(({ name, region, lat, lon }) => ({ name, region, lat, lon })));
    this.#detail = { ...d, saved: !d.saved };
    this.#render();
  }

  #toggleHome(): void {
    const d = this.#detail;
    if (!d) return;
    this.#home = d.home ? null : { name: d.title, region: d.region, lat: d.lat, lon: d.lon };
    storage.set(KEY.home, this.#home);
    this.#detail = { ...d, home: !d.home };
    this.#render();
  }

  async #share(title: string): Promise<void> {
    const url = location.href;
    try {
      if (navigator.share) return await navigator.share({ title: `Air quality: ${title}`, url });
      await navigator.clipboard.writeText(url);
      this.#flash('share', 'Link copied.');
    } catch (e) {
      if (!isAbort(e)) this.#flash('share', 'Could not share. Copy the address from your browser instead.');
    }
  }

  #locate(): void {
    this.#problem('locate', 'Finding where you are…');
    navigator.geolocation.getCurrentPosition(
      ({ coords: c }) => {
        if (this.#d.disposed) return;
        this.#problem('locate', null);
        // Rounded to about 1 km: the model is far coarser, and the provider needs no more than that.
        const at = { lat: +c.latitude.toFixed(2), lon: +c.longitude.toFixed(2) };
        this.#openPlace({ ...at, name: 'Where you are', region: coords(at) }, 9, true);
      },
      () => this.#problem('locate', 'Location is unavailable. Search for your town instead.'),
      { timeout: 10_000, maximumAge: 5 * MIN },
    );
  }

  // ---- rendering -----------------------------------------------------------------------------

  #render(): void {
    if (this.#d.disposed || this.#asking) return;
    const scroll = this.#body.scrollTop;
    if (this.#detail) {
      const { title } = this.#detail;
      const view = detail(this.#detail, {
        close: () => this.#closeDetail(),
        toggleSaved: () => this.#toggleSaved(),
        toggleHome: () => this.#toggleHome(),
        retry: () => void this.#reload?.(),
        share: /^https?:$/.test(location.protocol) && import.meta.env.MODE !== 'preview' ? () => void this.#share(title) : undefined,
      });
      this.#body.replaceChildren(view.el);
      this.#body.scrollTop = scroll;
      view.mounted();
      return;
    }
    this.#body.replaceChildren(
      overview(this.#view, {
        tab: (tab) => ((this.#view = { ...this.#view, tab }), this.#sheet.snap === 'peek' && this.#sheet.set('half'), this.#render()),
        band: (band) => ((this.#view = { ...this.#view, band }), void this.#map.highlightBand(band), this.#render()),
        scale: (id) => this.#setScale(id),
        open: (p) => this.#openPlace(p, this.#view.region ? undefined : 5),
        addStations: () => this.#askToken(),
        retry: () => ((this.#view = { ...this.#view, error: null }), this.#render(), this.#pollers.cities.kick()),
      }),
    );
    this.#body.scrollTop = scroll; // a refresh must not throw the reader back to the top
  }

  /** A message that clears itself. */
  #flash(key: string, text: string): void {
    this.#problem(key, text);
    const timer = setTimeout(() => this.#problem(key, null), 4000);
    this.#d.add(() => clearTimeout(timer));
  }

  #problem(key: string, text: string | null): void {
    if (text) this.#problems.set(key, text);
    else this.#problems.delete(key);
    this.#status.textContent = [...this.#problems.values()].at(-1) ?? '';
  }

  #inset(): void {
    if (!this.#sheet) return;
    const wide = innerWidth >= 900;
    const share = { peek: 0, half: 0.57, full: 0.57 }[this.#sheet.snap];
    this.#map.setInsets(wide ? { top: 0, right: 0, bottom: 0, left: 400 } : { top: 112, right: 0, left: 0, bottom: share ? innerHeight * share : 220 });
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const coords = ({ lat, lon }: LatLon) => `${Math.abs(lat).toFixed(2)}°${lat < 0 ? 'S' : 'N'}, ${Math.abs(lon).toFixed(2)}°${lon < 0 ? 'W' : 'E'}`;
