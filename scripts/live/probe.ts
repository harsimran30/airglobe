// Manual check: runs the real adapters against the live APIs from a browser page and prints a summary.
// Bundle with `npx rolldown scripts/live/probe.ts --format iife --minify` and run it in any page's console.
import { HttpClient } from '../../src/core/http';
import { fetchAqiMatrix, fetchPoint, searchPlaces } from '../../src/providers/openMeteo';
import { fetchSensors } from '../../src/providers/sensorCommunity';
import { fetchStation, fetchStations } from '../../src/providers/waqi';

const lines: string[] = [];
const http = (n: string) => new HttpClient(n, { maxConcurrent: 3, capacity: 500, refillPerSec: 5 });
const step = async (name: string, fn: () => Promise<unknown>) => {
  try {
    lines.push(`OK ${name} ${JSON.stringify(await fn())}`);
  } catch (e) {
    lines.push(`ERR ${name} ${(e as { kind?: string }).kind} ${(e as Error).message}`);
  }
};
void (async () => {
  const air = http('Open-Meteo');
  const grid = Array.from({ length: 210 }, (_, i) => ({ lat: -50 + (i % 14) * 8, lon: -170 + Math.floor(i / 14) * 24 }));
  await step('matrix', async () => {
    const m = await fetchAqiMatrix(air, grid);
    return [m.start, m.complete, m.values.length, m.values.filter((v) => v < 0).length, Math.max(...m.values)];
  });
  await step('point', () => fetchPoint(air, { lat: 28.65, lon: 77.25 }));
  await step('search', async () => (await searchPlaces(http('geo'), 'nuremberg'))[0]);
  await step('sensors', async () => {
    const r = await fetchSensors(http('sc'));
    const f = JSON.parse(new TextDecoder().decode(r.geojson)).features as { properties: { a: number } }[];
    const a = f.map((x) => x.properties.a).sort((x, y) => x - y);
    return [r.count, r.at, a[a.length >> 1], a.at(-1), f[0]];
  });
  await step('station', () => fetchStation(http('waqi'), 1437, 'demo'));
  await step('stations, bad token', () => fetchStations(http('waqi'), { south: 1, north: 2, west: 1, east: 2 }, 'bad'));
  document.body.innerText = `${lines.join('\n')}\nFINISHED`;
})();
