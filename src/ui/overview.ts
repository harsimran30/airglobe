import { bandIndex, bandOf, bandRange, SCALES, type Scale, type ScaleId } from '../core/aqi';
import type { CitiesResult, CityAqi, LatLon, RegionResult } from '../core/types';
import { sourceLabel } from './detail';
import { ago, countryName, h } from './dom';

export type Tab = 'worst' | 'cleanest' | 'saved';

export interface SavedPlace extends LatLon {
  name: string;
  region: string;
  aqi?: number | null;
}

export interface OverviewState {
  /** World sample, shown zoomed out. */
  cities: CitiesResult | null;
  /** Cities of the current view, shown zoomed in. */
  region: RegionResult | null;
  canAddStations: boolean;
  /** ISO code of the country last searched for. Names the list for as long as it is in view. */
  searched: string | null;
  /** Last time the live readings were fetched, and the newest reading among them. */
  checked: { at: number; newest: number } | null;
  error: string | null;
  scale: ScaleId;
  tab: Tab;
  band: number | null;
  saved: SavedPlace[];
}

export interface OverviewActions {
  tab(t: Tab): void;
  band(b: number | null): void;
  scale(id: ScaleId): void;
  open(p: LatLon & { name: string; region: string }): void;
  retry(): void;
  addStations(): void;
}

/** A country that fills most of the view names the list, and its neighbours' towns stay on the map only. */
function focus(cities: CityAqi[], searched: string | null): { name: string | null; cities: CityAqi[] } {
  const byCountry = new Map<string, CityAqi[]>();
  for (const c of cities) byCountry.set(c.cc, [...(byCountry.get(c.cc) ?? []), c]);
  const asked = searched ? byCountry.get(searched) : undefined;
  if (searched && asked && asked.length > 2) return { name: countryName(searched), cities: asked };
  const [cc, own] = [...byCountry].sort((a, b) => b[1].length - a[1].length)[0] ?? ['', []];
  return own.length >= cities.length * 0.5 && own.length > 2 ? { name: countryName(cc), cities: own } : { name: null, cities };
}

const TABS: Record<Tab, string> = { worst: 'Worst', cleanest: 'Cleanest', saved: 'Saved' };

const row = (name: string, region: string, aqi: number | null | undefined, scale: Scale, open: () => void) =>
  h(
    'li',
    {},
    h(
      'button',
      { type: 'button', class: 'row', onclick: open },
      h('span', {}, name, h('small', {}, region)),
      aqi == null ? h('em', {}, '–') : h('em', { style: `background:${bandOf(aqi, scale).color};color:${bandOf(aqi, scale).ink}` }, String(aqi)),
    ),
  );

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function overview(s: OverviewState, act: OverviewActions): HTMLElement {
  const source = s.region?.cities.length ? s.region : s.cities;
  if (!source) {
    return h(
      'section',
      { class: 'overview' },
      h('h1', {}, s.error ? 'No data yet' : 'Reading the air…'),
      h('p', { class: 'muted' }, s.error ?? 'Loading 450 cities.'),
      s.error && h('button', { type: 'button', class: 'button', onclick: act.retry }, 'Try again'),
    );
  }
  const scale = SCALES[s.scale];
  const zoomed = source === s.region;
  const { at } = source;
  const { name: country, cities } = zoomed ? focus(source.cities, s.searched) : { name: null, cities: source.cities };
  const snapshot = s.cities?.snapshot;
  const live = cities.filter((c) => c.measured).length;
  const counts = scale.bands.map(() => 0);
  for (const c of cities) counts[bandIndex(c.aqi, scale)]!++;
  const bad = cities.filter((c) => c.aqi > scale.limit).length;
  const inBand = s.band == null ? cities : cities.filter((c) => bandIndex(c.aqi, scale) === s.band);
  const sign = s.tab === 'worst' ? -1 : 1;
  const ranked = [...inBand].sort((a, b) => sign * (a.aqi - b.aqi) || a.name.localeCompare(b.name)).slice(0, zoomed ? undefined : 40);
  const when = snapshot ? 'Frozen sample from December 26 and 27, 2026' : `Modelled for ${clock(at)}`;

  const list =
    s.tab === 'saved'
      ? s.saved.length
        ? h('ol', {}, ...s.saved.map((p) => row(p.name, p.region, p.aqi, scale, () => act.open(p))))
        : h('p', { class: 'muted' }, 'Tap the star on any place to keep it here.')
      : ranked.length
        ? h('ol', {}, ...ranked.map((c) => row(c.name, zoomed ? [country ? '' : countryName(c.cc), c.measured ? `${sourceLabel(c.measured)}, ${ago(c.measured.at)}` : 'Model estimate'].filter(Boolean).join(' · ') : countryName(c.cc), c.aqi, scale, () => act.open({ ...c, region: countryName(c.cc) }))))
        : h('p', { class: 'muted' }, 'No city is in this band right now.');

  return h(
    'section',
    { class: 'overview' },
    h('h1', {}, zoomed ? `${country ?? 'In view'}: ${scale.bad} air in ${bad} of ${cities.length} places` : `${scale.bad === 'poor' ? 'Poor' : 'Unhealthy'} air in ${bad} of ${cities.length} cities`),
    h('p', { class: 'muted' }, zoomed ? `${scale.label} above ${scale.limit}. ${live} measured, ${cities.length - live} modelled. ${snapshot ? `${when}. ` : ''}Zoom in for smaller towns.` : `${scale.label} above ${scale.limit}. ${when}.`),
    zoomed && !snapshot && s.checked && h('p', { class: 'muted' }, `Live readings checked at ${clock(s.checked.at)}, newest from ${clock(s.checked.newest)}. Checks again every 5 minutes.`),
    h('p', { class: 'muted nomap-note' }, 'This browser can’t draw the map (WebGL2 is off). Lists, search and details still work.'),
    h(
      'div',
      { class: 'scale', role: 'group', 'aria-label': 'Filter by AQI band' },
      ...scale.bands.map((b, i) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(s.band === i),
            'aria-label': `${b.name}, AQI ${bandRange(i, scale)}: ${counts[i]} cities`,
            title: b.name,
            style: `flex-grow:${Math.max(counts[i]!, cities.length * 0.09)}`,
            onclick: () => act.band(s.band === i ? null : i),
          },
          h('i', { style: `background:${b.color};color:${b.ink}` }, String(counts[i])),
          h('small', {}, bandRange(i, scale).replace(/–.*/, '')),
        ),
      ),
    ),
    h(
      'div',
      { class: 'pick', role: 'group', 'aria-label': 'AQI scale' },
      ...Object.values(SCALES).map((x) => h('button', { type: 'button', 'aria-pressed': String(x === scale), onclick: () => act.scale(x.id) }, x.label)),
    ),
    scale.note && h('p', { class: 'muted note' }, scale.note),
    zoomed && s.canAddStations && !snapshot && s.checked && live < cities.length * 0.2 && h('button', { type: 'button', class: 'button wide', onclick: act.addStations }, 'Few live readings here. Add WAQI stations'),
    h(
      'div',
      { class: 'tabs', role: 'group', 'aria-label': 'List' },
      ...(Object.keys(TABS) as Tab[]).map((t) => h('button', { type: 'button', 'aria-pressed': String(s.tab === t), onclick: () => act.tab(t) }, TABS[t])),
    ),
    list,
    h(
      'footer',
      { class: 'muted' },
      'White-ringed cities show a live reading. The rest are CAMS model estimates for this hour from ',
      h('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Open-Meteo'),
      ' (CC BY 4.0). Readings: ',
      h('a', { href: 'https://openaq.org/', target: '_blank', rel: 'noopener' }, 'OpenAQ'),
      ' via Esri, ',
      h('a', { href: 'https://sensor.community/', target: '_blank', rel: 'noopener' }, 'Sensor.Community'),
      ' and ',
      h('a', { href: 'https://waqi.info/', target: '_blank', rel: 'noopener' }, 'World Air Quality Index Project'),
      '. City list: GeoNames. Not for medical or emergency decisions.',
    ),
  );
}
