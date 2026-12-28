// Regenerates src/data/places.txt: every populated place over 1 000 people, largest first, at least
// 20 km apart (closer towns share a model cell, so they would only repeat the same value).
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const MIN_POP = 1000, KM = 20, CELL = KM / 111;
const SKIP = new Set(['PPLX', 'PPLH', 'PPLQ', 'PPLW']); // suburbs, historical, abandoned, destroyed
const all = createRequire(import.meta.url)('all-the-cities')
  .filter((c) => c.population >= MIN_POP && !SKIP.has(c.featureCode))
  .sort((a, b) => b.population - a.population);
const grid = new Map(), out = [];
for (const c of all) {
  const [lon, lat] = c.loc.coordinates;
  const k = Math.cos((lat * Math.PI) / 180), gy = Math.floor(lat / CELL), gx = Math.floor(lon / CELL), reach = Math.ceil(1 / Math.max(k, 0.1));
  let free = true;
  for (let y = gy - 1; y <= gy + 1 && free; y++)
    for (let x = gx - reach; x <= gx + reach && free; x++)
      free = !(grid.get(`${y},${x}`) ?? []).some(([a, b]) => Math.hypot((a - lat) * 111, (b - lon) * 111 * k) < KM);
  if (!free) continue;
  const g = `${gy},${gx}`;
  grid.set(g, [...(grid.get(g) ?? []), [lat, lon]]);
  out.push(`${c.name.replaceAll('|', ' ')}|${c.country}|${lat.toFixed(2)}|${lon.toFixed(2)}`);
}
writeFileSync(new URL('../src/data/places.txt', import.meta.url), out.join('\n'));
console.log(out.length, 'places');
