/** AQI maths: the US EPA index (PM2.5 breakpoints in force since May 2024) and India's CPCB index. */

export interface Band {
  max: number;
  name: string;
  color: string;
  ink: string;
  advice: string;
}

const US_BANDS: readonly Band[] = [
  { max: 50, name: 'Good', color: '#58c96a', ink: '#0d1a10', advice: 'Fine for everyone to be outside.' },
  { max: 100, name: 'Moderate', color: '#f2d43d', ink: '#1f1a02', advice: 'Fine for most. If you are unusually sensitive, watch for symptoms.' },
  { max: 150, name: 'Unhealthy for sensitive groups', color: '#ff9233', ink: '#231002', advice: 'Children, older adults and people with heart or lung disease should cut back on long or hard exertion outdoors.' },
  { max: 200, name: 'Unhealthy', color: '#d93636', ink: '#ffffff', advice: 'Everyone should cut back on long or hard exertion outdoors. Sensitive groups should avoid it.' },
  { max: 300, name: 'Very unhealthy', color: '#9a4fbf', ink: '#ffffff', advice: 'Avoid exertion outdoors. Sensitive groups should stay indoors with the windows shut.' },
  { max: Infinity, name: 'Hazardous', color: '#8c1c44', ink: '#ffffff', advice: 'Everyone should stay indoors, and filter the air if possible.' },
];

/** Colours follow CPCB's order (two greens, then yellow to maroon). Advice paraphrases its health statements. */
const IN_BANDS: readonly Band[] = [
  { max: 50, name: 'Good', color: '#3fae5a', ink: '#07170b', advice: 'Fine for everyone to be outside.' },
  { max: 100, name: 'Satisfactory', color: '#a9d85c', ink: '#141c04', advice: 'Fine for most. Sensitive people may feel minor breathing discomfort.' },
  { max: 200, name: 'Moderate', color: '#f2d43d', ink: '#1f1a02', advice: 'People with asthma, lung or heart disease, children and older adults may feel discomfort and should cut back on exertion outdoors.' },
  { max: 300, name: 'Poor', color: '#ff9233', ink: '#231002', advice: 'Long exposure causes breathing discomfort for most people. Cut back on exertion outdoors.' },
  { max: 400, name: 'Very poor', color: '#d93636', ink: '#ffffff', advice: 'Long exposure can cause respiratory illness. Avoid exertion outdoors, and stay in if you have lung or heart disease.' },
  { max: Infinity, name: 'Severe', color: '#8c1c44', ink: '#ffffff', advice: 'This affects healthy people too, even in light activity. Stay indoors, and filter the air if possible.' },
];

export type ScaleId = 'us' | 'in';
export interface Scale {
  id: ScaleId;
  label: string;
  bands: readonly Band[];
  /** Values above this count as bad air in headlines. */
  limit: number;
  bad: string;
  /** Shown wherever the scale could be mistaken for the agency's own number. */
  note?: string;
}

export const SCALES: Record<ScaleId, Scale> = {
  us: { id: 'us', label: 'US AQI', bands: US_BANDS, limit: 100, bad: 'unhealthy', note: 'The US and India turn the same pollution into different AQI numbers. The whole map uses one scale at a time, so places stay comparable.' },
  in: {
    id: 'in',
    label: 'India AQI',
    bands: IN_BANDS,
    limit: 200,
    bad: 'poor',
    note: 'India’s scale applied to PM2.5 and PM10 now. CPCB’s own AQI averages 24 hours and covers more pollutants, so its number moves more slowly and can differ.',
  },
};

export const bandIndex = (aqi: number, s: Scale): number => s.bands.findIndex((b) => aqi <= b.max);
export const bandOf = (aqi: number, s: Scale): Band => s.bands[bandIndex(aqi, s)]!;
/** "51–100", or "401+" for the last band. */
export const bandRange = (i: number, s: Scale): string => {
  const from = i ? s.bands[i - 1]!.max + 1 : 0;
  return s.bands[i]!.max === Infinity ? `${from}+` : `${from}–${s.bands[i]!.max}`;
};

type Row = readonly [cLo: number, cHi: number, iLo: number, iHi: number];

const PM25: readonly Row[] = [
  [0, 9.0, 0, 50],
  [9.1, 35.4, 51, 100],
  [35.5, 55.4, 101, 150],
  [55.5, 125.4, 151, 200],
  [125.5, 225.4, 201, 300],
  [225.5, 325.4, 301, 500],
];
const PM10: readonly Row[] = [
  [0, 54, 0, 50],
  [55, 154, 51, 100],
  [155, 254, 101, 150],
  [255, 354, 151, 200],
  [355, 424, 201, 300],
  [425, 604, 301, 500],
];

function interpolate(rows: readonly Row[], c: number): number {
  for (const [cLo, cHi, iLo, iHi] of rows) {
    if (c <= cHi) return Math.round(((iHi - iLo) / (cHi - cLo)) * (c - cLo) + iLo);
  }
  return 500;
}

const usable = (c: number | null | undefined): c is number => c != null && Number.isFinite(c) && c >= 0;

/** EPA truncates (never rounds) concentrations before the lookup. The epsilon absorbs float error such as 9.1 * 10 = 90.999… */
const trunc = (c: number, digits: number): number => Math.floor(c * 10 ** digits + 1e-6) / 10 ** digits;

/** CPCB's pieces meet without gaps, so [concentration, index] corners are enough.
 * CPCB leaves "Severe" open-ended, so its last row here repeats the width of the row before it, and stops at 500. */
const line = (corners: readonly (readonly [number, number])[], c: number): number => {
  const i = corners.findIndex(([x]) => c <= x);
  if (i < 0) return 500;
  if (i === 0) return 0;
  const [[x0, y0], [x1, y1]] = [corners[i - 1]!, corners[i]!];
  return Math.round(y0 + ((c - x0) * (y1 - y0)) / (x1 - x0));
};
const IN_PM25 = [[0, 0], [30, 50], [60, 100], [90, 200], [120, 300], [250, 400], [380, 500]] as const;
const IN_PM10 = [[0, 0], [50, 50], [100, 100], [250, 200], [350, 300], [430, 400], [510, 500]] as const;

export const pm25ToAqi = (c: number | null | undefined): number | null => (usable(c) ? interpolate(PM25, trunc(c, 1)) : null);
export const pm10ToAqi = (c: number | null | undefined): number | null => (usable(c) ? interpolate(PM10, trunc(c, 0)) : null);

export const pm25ToIndia = (c: number | null | undefined): number | null => (usable(c) ? line(IN_PM25, c) : null);
export const pm10ToIndia = (c: number | null | undefined): number | null => (usable(c) ? line(IN_PM10, c) : null);

/** The AQI is the worst sub-index, not an average. */
export function combine(...indices: (number | null)[]): number | null {
  const present = indices.filter((i): i is number => i != null);
  return present.length ? Math.max(...present) : null;
}

export const NOWCAST_HOURS = 12;

/**
 * EPA NowCast for PM: a 12-hour mean that leans on recent hours when levels are changing.
 * `end` is the index of the hour wanted. Needs two of the last three hours, as the EPA does.
 */
export function nowcast(hourly: readonly (number | null)[], end: number): number | null {
  let min = Infinity;
  let max = 0;
  let recent = 0;
  for (let ago = 0; ago < NOWCAST_HOURS; ago++) {
    const c = hourly[end - ago];
    if (!usable(c)) continue;
    if (ago < 3) recent++;
    min = Math.min(min, c);
    max = Math.max(max, c);
  }
  if (recent < 2) return null;
  const weight = max > 0 ? Math.max(0.5, min / max) : 1; // 1 - (max - min) / max
  let sum = 0;
  let weights = 0;
  for (let ago = 0; ago < NOWCAST_HOURS; ago++) {
    const c = hourly[end - ago];
    if (!usable(c)) continue;
    sum += c * weight ** ago;
    weights += weight ** ago;
  }
  return sum / weights;
}

export const pmIndex = (scale: ScaleId, pm25: number | null, pm10: number | null): number | null =>
  scale === 'us' ? combine(pm25ToAqi(pm25), pm10ToAqi(pm10)) : combine(pm25ToIndia(pm25), pm10ToIndia(pm10));
