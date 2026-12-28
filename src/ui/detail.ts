import { adviceFor, bandOf, SCALE_IDS, SCALES, shown, type Indices, type ScaleId } from '../core/aqi';
import { cleanestStretch } from '../core/plan';
import type { LatLon, Measured, PointDetail, PollutantKey, StationDetail } from '../core/types';
import { ago, h, icon, ICONS, link } from './dom';
import { hourlyChart } from './hourly';
import { drawSky, visualRangeKm } from './sky';

export interface DetailState extends LatLon {
  kind: 'model' | 'sensor' | 'sensors' | 'station';
  title: string;
  region: string;
  aqi: number | null;
  /** The same air on every scale. */
  on?: Indices | undefined;
  /** When the headline value was measured, epoch ms. */
  at: number | null;
  /** Set when a city shows a nearby reading instead of the model. */
  near?: Measured | undefined;
  sensor?: { id: number; pm25: number | null; pm10: number | null };
  station?: StationDetail;
  model?: PointDetail;
  loading: boolean;
  errors: string[];
  saved: boolean;
  /** This is the place the app opens on. */
  home: boolean;
  scale: ScaleId;
}

export interface DetailActions {
  close(): void;
  toggleSaved(): void;
  retry(): void;
  toggleHome(): void;
  /** Absent where a link to this page would not work. */
  share?: (() => void) | undefined;
}

const LABEL: Record<PollutantKey, string> = { pm25: 'PM2.5', pm10: 'PM10', no2: 'NO₂', o3: 'Ozone', so2: 'SO₂', co: 'CO' };
/** WHO 2021 guideline levels in µg/m³: 24-hour means, except ozone (8-hour). */
const WHO: Record<PollutantKey, number> = { pm25: 15, pm10: 45, no2: 25, o3: 100, so2: 40, co: 4000 };
const KEYS = Object.keys(LABEL) as PollutantKey[];
const BAR_MAX = 4; // bars top out at 4× the guideline

const SOURCE: Record<DetailState['kind'], string> = {
  model: 'Model estimate for this area and hour',
  sensor: 'Low-cost sensor',
  station: 'Official station',
  sensors: 'Low-cost sensors',
};

export const sourceLabel = (m: Measured): string =>
  m.by === 'station' ? (m.km ? `Official station ${m.km} km away` : 'Official station in town') : `Median of ${m.count} low-cost sensors nearby`;

const amount = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en') : v.toFixed(1));

function meter(label: string, fill: number, value: string, note: string, tick?: number) {
  return h(
    'li',
    {},
    h('span', {}, label),
    h('div', { class: 'meter' }, h('i', { style: `width:${Math.min(100, fill * 100)}%` }), tick != null && h('b', { style: `left:${tick * 100}%` })),
    h('span', { class: 'value' }, value, h('small', {}, note)),
  );
}

const hour = (ms: number, utcOffsetSec: number) => new Intl.DateTimeFormat([], { hour: 'numeric', timeZone: 'UTC' }).format(ms + utcOffsetSec * 1000);

/** When to go out, in one line. Silent when the air is already good. */
export function planLine(m: PointDetail, aqi: number | null, clean: number, now = Date.now()): string | null {
  if (!m.hourly.pm25 || aqi == null || aqi <= clean) return null;
  const s = cleanestStretch(m.hourly.pm25, m.hourly.start, now, m.utcOffsetSec);
  if (!s) return null;
  if (s.ratio > 0.85) return 'No daytime stretch in the next 24 hours looks much cleaner than now.';
  const day = (ms: number) => Math.floor((ms + m.utcOffsetSec * 1000) / 86_400_000);
  const when = `${day(s.from) > day(now) ? 'tomorrow' : 'today'}, ${hour(s.from, m.utcOffsetSec)} to ${hour(s.to, m.utcOffsetSec)}`;
  return `Cleanest time to be out: ${when}. PM2.5 is forecast about ${Math.round((1 - s.ratio) * 20) * 5}% lower than now.`;
}

/** Returns the view plus `mounted`, which draws the canvas once the element has a size. */
export function detail(s: DetailState, act: DetailActions): { el: HTMLElement; mounted(): void } {
  const scale = SCALES[s.scale];
  const band = s.aqi == null ? null : bandOf(s.aqi, scale);
  // India's number only where people meet it; elsewhere it is noise.
  const indian = /(^|, )India$|^CPCB$/.test(s.region);
  const others = SCALE_IDS.filter((id) => id !== s.scale && s.on?.[id] != null && (id !== 'in' || indian));
  const plan = s.model ? planLine(s.model, s.aqi, scale.bands[0]!.max) : null;
  const pm25 = s.sensor?.pm25 ?? s.model?.pollutants.pm25 ?? null;
  const sky = h('canvas', { class: 'sky', 'aria-hidden': 'true' });
  const gap = s.kind !== 'model' && s.aqi != null && s.model?.aqi != null ? s.model.aqi : null;

  const el = h(
    'section',
    { class: 'detail' },
    h(
      'div',
      { class: 'hero' },
      sky,
      h('button', { type: 'button', class: 'round', 'aria-label': 'Back to world overview', onclick: act.close }, icon(ICONS.close)),
      h('button', { type: 'button', class: 'round star', 'aria-pressed': String(s.saved), 'aria-label': 'Save this place', onclick: act.toggleSaved }, icon(ICONS.star)),
      act.share && h('button', { type: 'button', class: 'round share', 'aria-label': 'Share a link to this place', onclick: act.share }, icon(ICONS.share)),
      pm25 != null && h('p', {}, `Haze as PM2.5 would make it: visibility about ${Math.round(visualRangeKm(pm25))} km`),
    ),
    h(
      'div',
      { class: 'headline' },
      h('strong', { style: band ? `background:${band.color};color:${band.ink}` : '' }, s.aqi == null ? '–' : shown(s.aqi, s.scale)),
      h('div', {}, h('h1', {}, s.title), h('p', { class: 'muted' }, [s.region, scale.label, s.near ? sourceLabel(s.near) : SOURCE[s.kind], s.at && s.kind !== 'model' ? ago(s.at) : ''].filter(Boolean).join(' · '))),
    ),
    band ? h('p', { class: 'advice' }, h('b', {}, `${band.name}. `), adviceFor(s.on, s.aqi!, scale)) : !s.loading && h('p', { class: 'advice' }, 'There is no current reading here.'),
    others.length > 0 && h('p', { class: 'muted same' }, `Same air: ${others.map((id) => `${SCALES[id].label} ${shown(s.on![id]!, id)}`).join(' · ')}`),
    plan && h('p', { class: 'plan' }, plan),
    gap != null && h('p', { class: 'muted' }, `The model puts this area at ${gap}. A street-level reading and a 10–45 km model cell often differ.`),
    h('button', { type: 'button', class: 'button quiet home', 'aria-pressed': String(s.home), onclick: act.toggleHome }, s.home ? 'The app opens here. Undo' : 'Open the app here every time'),
    ...s.errors.map((e) => h('p', { class: 'error', role: 'alert' }, e, ' ', h('button', { type: 'button', onclick: act.retry }, 'Try again'))),
    s.loading && h('p', { class: 'muted', role: 'status' }, s.model && s.kind === 'model' ? 'Checking monitors nearby…' : 'Loading details…'),
  );

  if (s.sensor) {
    el.append(
      h('h2', {}, 'Measured'),
      h(
        'ul',
        { class: 'meters' },
        ...(['pm25', 'pm10'] as const).flatMap((k) => {
          const v = s.sensor![k];
          return v == null ? [] : [meter(LABEL[k], v / WHO[k] / BAR_MAX, `${amount(v)} µg/m³`, `${(v / WHO[k]).toFixed(1)}× WHO`, 1 / BAR_MAX)];
        }),
      ),
      h('p', { class: 'muted' }, `${s.kind === 'sensor' ? 'Low-cost optical sensors read high in fog and humid air. ' : ''}The AQI is converted from this one reading, not a longer average.`),
    );
  }
  if (s.station) {
    const sub = KEYS.filter((k) => s.station!.subIndices[k] != null);
    if (sub.length) {
      el.append(
        h('h2', {}, 'AQI by pollutant'),
        h('ul', { class: 'meters' }, ...sub.map((k) => meter(LABEL[k], s.station!.subIndices[k]! / 300, String(Math.round(s.station!.subIndices[k]!)), k === s.station!.dominant ? 'highest' : ''))),
      );
    }
  }
  if (s.model) {
    el.append(h('h2', {}, 'Yesterday to the day after tomorrow'), hourlyChart(s.model, scale, s.model.at || Date.now()));
    const present = KEYS.filter((k) => s.model!.pollutants[k] != null);
    if (s.kind === 'model' && present.length) {
      el.append(
        h('h2', {}, 'Pollutants now'),
        h(
          'ul',
          { class: 'meters' },
          ...present.map((k) => {
            const v = s.model!.pollutants[k]!;
            return meter(LABEL[k], v / WHO[k] / BAR_MAX, `${amount(v)} µg/m³`, `${(v / WHO[k]).toFixed(1)}× WHO`, 1 / BAR_MAX);
          }),
        ),
        h('p', { class: 'muted' }, 'The notch marks the WHO 2021 guideline (24-hour mean, 8-hour for ozone). This is one hour, so read it as a guide.'),
      );
    }
  }
  el.append(h('p', { class: 'muted' }, scale.note));
  if (s.station?.attributions.length) {
    el.append(h('p', { class: 'muted credits' }, 'Data: ', ...s.station.attributions.flatMap((a, i) => [i ? ', ' : '', link(a.name, a.url)])));
  }
  return { el, mounted: () => (pm25 == null ? sky.parentElement!.classList.add('plain') : drawSky(sky, pm25)) };
}
