import { describe, expect, it } from 'vitest';
import placesText from '../src/data/places.txt?raw';
import { fromHash, toHash } from '../src/core/link';
import { PlaceIndex } from '../src/core/places';
import { cleanestStretch } from '../src/core/plan';

const HOUR = 3_600_000;

describe('cleanest hours', () => {
  const IST = 19_800;
  /** Midnight in India, so index = local hour. */
  const start = Date.UTC(2026, 11, 26, 18, 30);
  const day = (dirty: number, clean: Record<number, number>) => Array.from({ length: 48 }, (_, h) => clean[h] ?? dirty);

  it('finds the best three hours of the day', () => {
    const s = cleanestStretch(day(200, { 13: 100, 14: 80, 15: 90 }), start, start + 9 * HOUR, IST)!;
    expect((s.from - start) / HOUR).toBe(13);
    expect((s.to - start) / HOUR).toBe(16);
    expect(s.ratio).toBeCloseTo(0.45);
  });
  it('ignores cleaner air in the middle of the night', () => {
    const s = cleanestStretch(day(200, { 26: 5, 27: 5, 28: 5, 33: 120, 34: 120, 35: 120 }), start, start + 20 * HOUR, IST)!;
    expect((s.from - start) / HOUR).toBe(33);
  });
  it('looks no further than 24 hours, and skips gaps', () => {
    expect((cleanestStretch(day(200, { 40: 1, 41: 1, 42: 1 }), start, start + 8 * HOUR, IST)!.from - start) / HOUR).toBeLessThan(32);
    expect(cleanestStretch(Array(48).fill(null), start, start, IST)).toBeNull();
    expect(cleanestStretch([], start, start, IST)).toBeNull();
  });
});

describe('share links', () => {
  it('round-trips a place', () => {
    const p = { lat: 28.6358, lon: 77.2245, name: 'Delhi & NCR #1', region: 'India' };
    expect(fromHash(toHash(p))).toEqual(p);
    expect(fromHash(toHash({ lat: -33.87, lon: -0.5, name: 'São Paulo', region: '' }))).toEqual({ lat: -33.87, lon: -0.5, name: 'São Paulo', region: '' });
  });
  it('refuses anything malformed or out of range, and caps text', () => {
    for (const bad of ['', '#', '#at=1', '#at=91,0', '#at=0,181', '#at=1e1,2', '#at=NaN,2', '#at=1,2,3', '#name=x']) expect(fromHash(bad), bad).toBeNull();
    expect(fromHash(`#at=1,2&name=${'x'.repeat(500)}`)!.name).toHaveLength(80);
    expect(fromHash('#at=1,2')!.name).toBe('Shared place');
  });
});

describe('nearest town', () => {
  const index = new PlaceIndex(placesText);
  it('names a coordinate, also across the antimeridian', () => {
    expect(index.nearest({ lat: 28.62, lon: 77.21 })).toMatchObject({ cc: 'IN' });
    expect(index.nearest({ lat: -33.86, lon: 151.2 })).toMatchObject({ name: 'Sydney', km: expect.any(Number) });
    expect(index.nearest({ lat: -16.8, lon: -179.95 }, 300)?.cc).toBe('FJ');
  });
  it('gives nothing in open sea', () => expect(index.nearest({ lat: 0, lon: -30 })).toBeNull());
});
