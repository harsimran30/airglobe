import { describe, expect, it } from 'vitest';
import { adviceFor, bandIndex, bandRange, combine, nowcast, pm10ToAqi, pm10ToIndia, pm25ToAqi, pm25ToIndia, pmIndex, SCALES, pmIndices, shown } from '../src/core/aqi';

describe('PM to US EPA AQI (2024 breakpoints)', () => {
  it.each([[0, 0], [9.0, 50], [9.1, 51], [35.4, 100], [35.5, 101], [55.4, 150], [55.5, 151], [125.4, 200], [125.5, 201], [225.4, 300], [225.5, 301], [325.4, 500], [900, 500]])(
    'PM2.5 %d gives %d', (c, aqi) => expect(pm25ToAqi(c)).toBe(aqi));
  it.each([[0, 0], [54, 50], [55, 51], [154, 100], [155, 101], [354, 200], [424, 300], [604, 500]])('PM10 %d gives %d', (c, aqi) => expect(pm10ToAqi(c)).toBe(aqi));

  it('truncates instead of rounding, as the EPA specifies', () => {
    expect(pm25ToAqi(9.09)).toBe(50);
    expect(pm10ToAqi(54.9)).toBe(50);
  });
  it('never falls into the gaps between table rows, and never decreases', () => {
    let last = 0;
    for (let c = 0; c < 400; c += 0.01) {
      const v = pm25ToAqi(c)!;
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
  it('treats missing and impossible values as missing, not as clean air', () => {
    for (const c of [null, undefined, NaN, -1, Infinity]) expect(pm25ToAqi(c)).toBeNull();
    expect(combine(null, null)).toBeNull();
    expect(combine(null, 40, 90)).toBe(90);
  });
  it('puts edge values in the right band', () => expect([0, 50, 51, 100, 101, 150, 200, 300, 301, 500].map((v) => bandIndex(v, SCALES.us))).toEqual([0, 0, 1, 1, 2, 2, 3, 4, 5, 5]));
});

describe("India's CPCB scale", () => {
  it.each([[0, 0], [30, 50], [60, 100], [90, 200], [120, 300], [250, 400], [2000, 500]])('PM2.5 %d gives %d', (c, aqi) => expect(pm25ToIndia(c)).toBe(aqi));
  it.each([[50, 50], [100, 100], [250, 200], [350, 300], [430, 400], [2000, 500]])('PM10 %d gives %d', (c, aqi) => expect(pm10ToIndia(c)).toBe(aqi));
  it('never decreases, and has no gaps', () => {
    let last = 0;
    for (let c = 0; c < 500; c += 0.05) {
      const v = pm25ToIndia(c)!;
      expect(v - last).toBeGreaterThanOrEqual(0);
      expect(v - last).toBeLessThanOrEqual(1);
      last = v;
    }
  });
  it('rates the same air very differently from the US scale', () => {
    expect(pmIndex('us', 55, null)).toBe(149);
    expect(pmIndex('in', 55, null)).toBe(92);
    expect(pmIndex('in', null, null)).toBeNull();
  });
  it('labels its own bands', () => expect(SCALES.in.bands.map((_, i) => bandRange(i, SCALES.in))).toEqual(['0–50', '51–100', '101–200', '201–300', '301–400', '401+']));
});

describe('the WHO scale', () => {
  it.each([[15, null, 100], [30, null, 200], [107, null, 713], [0, null, 0], [5, 90, 200], [null, 45, 100], [5000, null, 999]])('PM2.5 %s and PM10 %s give %d', (pm25, pm10, v) => expect(pmIndex('who', pm25, pm10)).toBe(v));
  it('needs a reading', () => expect(pmIndex('who', null, null)).toBeNull());
  it('ends its bands at the WHO interim targets', () => expect([15, 25, 37.5, 50, 75, 76].map((c) => bandIndex(pmIndex('who', c, null)!, SCALES.who))).toEqual([0, 1, 2, 3, 4, 5]));
});

it('never softens the advice when switching to the WHO scale', () => {
  for (let c = 0; c < 400; c += 5) {
    const on = pmIndices(c, null);
    expect(adviceFor(on, on.who, SCALES.who)).toBe(adviceFor(on, on.us, SCALES.us));
  }
  expect([shown(999, 'who'), shown(713, 'who'), shown(500, 'us')]).toEqual(['999+', '713', '500']);
});

it('means "at the official daily limit" by 100 on every scale', () => {
  expect(pmIndex('us', 35.4, null)).toBe(100);
  expect(pmIndex('in', 60, null)).toBe(100);
  expect(pmIndex('who', 15, null)).toBe(100);
});

describe('NowCast', () => {
  // Newest first, as published in the worked example by Minnesota PCA.
  const example = [50, 80, 75, 90, 82, 53, 64, 74, 21, 10, 16, 13].reverse();
  it('caps the weight at 0.5 for changing air', () => {
    let top = 0, bottom = 0;
    example.slice().reverse().forEach((c, i) => ((top += c * 0.5 ** i), (bottom += 0.5 ** i)));
    expect(nowcast(example, 11)).toBeCloseTo(top / bottom, 6);
  });
  it('is a plain mean when air is steady, and zero for zero', () => {
    expect(nowcast(Array(12).fill(20), 11)).toBeCloseTo(20);
    expect(nowcast(Array(12).fill(0), 11)).toBe(0);
  });
  it('needs two of the last three hours', () => {
    expect(nowcast([...Array(9).fill(5), null, null, 5], 11)).toBeNull();
    expect(nowcast([...Array(9).fill(5), 5, null, 5], 11)).toBeCloseTo(5);
  });
});
