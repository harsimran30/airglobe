import { describe, expect, it } from 'vitest';
import { countryBox } from '../src/ui/mapStyle';

describe('countryBox', () => {
  const box = (name: string, lat: number, lon: number) => countryBox({ name, lat, lon })?.map(Math.round);
  it('matches on location when the geocoder and the atlas name a country differently', () => {
    const us = box('United States of America', 0, 0);
    expect(us).toEqual([-125, 25, -67, 49]); // the lower 48, not Alaska
    expect(box('United States', 39.76, -98.5)).toEqual(us);
    expect(box('Democratic Republic of the Congo', -2.5, 23.5)).toEqual(box('Dem. Rep. Congo', 0, 0));
  });
  it('trusts the name over a point that falls outside the borders', () => expect(box('India', 0, 0)).toEqual(box('India', 22, 79)));
  it('gives nothing for open sea', () => expect(countryBox({ name: 'Atlantis', lat: 0, lon: -30 })).toBeNull());
});
