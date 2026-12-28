// Regenerates src/data/cities.json: [name, ISO2, lat, lon] rows.
// Greedy pick by population with a minimum spacing, so dense regions don't crowd out the rest of the world.
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const all = createRequire(import.meta.url)('all-the-cities');
const TARGET = 450, MIN_KM = 160, R = 6371, rad = Math.PI / 180;
const pos = (c) => [c.loc.coordinates[1], c.loc.coordinates[0]];
const km = ([a, b], [c, d]) => {
  const s = Math.sin(((c - a) * rad) / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(((d - b) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};
const sorted = all.filter((c) => c.population > 0 && c.featureCode !== 'PPLX').sort((a, b) => b.population - a.population);
const picked = [];
const take = (list, minKm) => {
  for (const c of list) {
    if (picked.length >= TARGET) return;
    if (picked.includes(c) || picked.some((p) => km(pos(p), pos(c)) < minKm)) continue;
    picked.push(c);
  }
};
take(sorted.filter((c) => c.population >= 4e6), 60);
take(sorted.filter((c) => c.featureCode === 'PPLC' && c.population >= 3e4), 60);
take(sorted, MIN_KM);
writeFileSync(new URL('../src/data/cities.json', import.meta.url),
  '[\n' + picked.map((c) => JSON.stringify([c.name, c.country, +pos(c)[0].toFixed(2), +pos(c)[1].toFixed(2)])).join(',\n') + '\n]\n');
console.log(picked.length, 'cities,', new Set(picked.map((c) => c.country)).size, 'countries');
