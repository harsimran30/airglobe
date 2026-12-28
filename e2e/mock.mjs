// Deterministic stand-ins for the live APIs, in the exact shapes captured from them.
const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000 / HOUR) * HOUR;
/** Smooth fake pollution field with hot spots over South Asia, East Asia and West Africa. */
const field = (lat, lon) => {
  const blob = (a, b, r, v) => v * Math.exp(-((lat - a) ** 2 + (lon - b) ** 2) / (2 * r * r));
  return Math.round(22 + 14 * Math.abs(Math.sin(lat * 3 + lon * 7)) + blob(27, 79, 9, 170) + blob(35, 114, 9, 110) + blob(12, 4, 10, 120) + blob(30, 45, 8, 60) + blob(20, -99, 5, 60));
};
import { readFileSync } from 'node:fs';
const real = JSON.parse(readFileSync(new URL('../src/preview/snapshot.json', import.meta.url))).monitors;
export const calls = { openaq: 0, air: 0, sensors: 0, stations: 0, geocode: 0, tiles: 0 };
export const faults = { air: null, sensors: null };
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const sensors = (() => {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const t = () => new Date(Date.now() - rnd() * 2e5).toISOString().slice(0, 19).replace('T', ' ');
  return () => JSON.stringify(Array.from({ length: 12000 }, (_, i) => {
    const pm = 3 + rnd() * rnd() * 40;
    return { id: 3e10 + i, sampling_rate: null, timestamp: t(), location: { id: i, latitude: (42 + rnd() * 14).toFixed(3), longitude: (-4 + rnd() * 30).toFixed(3), altitude: '100', country: 'DE', exact_location: 0, indoor: 0 },
      sensor: { id: i % 9000, pin: '1', sensor_type: { id: 14, name: 'SDS011', manufacturer: 'Nova Fitness' } }, sensordatavalues: [{ id: 1, value: (pm * 1.6).toFixed(2), value_type: 'P1' }, { id: 2, value: pm.toFixed(2), value_type: 'P2' }] };
  }));
})();

export async function mock(context) {
  await context.route(/^https?:\/\/(?!localhost)/, async (route) => {
    const u = new URL(route.request().url());
    const q = u.searchParams;
    if (u.host.startsWith('air-quality')) {
      calls.air++;
      if (faults.air) return faults.air(route);
      const lat = q.get('latitude').split(',').map(Number), lon = q.get('longitude').split(',').map(Number);
      const past = +(q.get('past_hours') ?? 0), n = past + +q.get('forecast_hours');
      const rows = lat.map((la, i) => {
        const a = field(la, lon[i]);
        const time = Array.from({ length: n }, (_, h) => now() + (h - past) * HOUR);
        const wave = (t) => Math.round(a * (1 + 0.3 * Math.sin(t / 14000)));
        return { latitude: la, longitude: lon[i], utc_offset_seconds: 19800, ...(q.has('current') && { current: { time: now(), interval: 3600, pm2_5: +(a * 0.55).toFixed(1), pm10: a * 0.9, nitrogen_dioxide: a * 0.2, ozone: 61, sulphur_dioxide: 9.4, carbon_monoxide: a * 7 } }), hourly: { time, ...Object.fromEntries(q.get('hourly').split(',').map((f) => [f, time.map((t) => (f === 'pm2_5' ? +(wave(t) * 0.5).toFixed(1) : f === 'pm10' ? wave(t) * 0.8 : 12))])) } };
      });
      return json(route, rows.length === 1 ? rows[0] : rows);
    }
    if (u.host.startsWith('data.sensor')) return calls.sensors++, faults.sensors ? faults.sensors(route) : json(route, sensors());
    if (u.host.startsWith('services9')) {
      calls.openaq++;
      const pm25 = u.pathname.includes('/0/');
      const official = real.map(([cc, name, v, x, y], i) => [name, v, x, y, cc === 'IN' ? 'CPCB' : 'AirNow', 'Government Monitor', i + 1]);
      const cheap = real.flatMap(([, name, v, x, y], i) => Array.from({ length: 30 }, (_, k) => [`${name} ${k}`, +(v * (0.7 + ((k * 37) % 60) / 100)).toFixed(1), x + Math.sin(k * 5 + i) * 1.6, y + Math.cos(k * 3 + i) * 1.1, 'Clarity', 'Clarity Sensor', 1000 + i * 30 + k]));
      const all = pm25 ? [...official, ...cheap] : [];
      const from = +q.get('resultOffset');
      const page = all.slice(from, from + 1000);
      const lastUpdated = new Date(Date.now() - 40 * 60_000).toISOString();
      return json(route, { features: page.map(([location, value, x, y, provider_name, instrument_name, location_id]) => ({ attributes: { location_id, location, lastUpdated, value, provider_name, instrument_name }, geometry: { x, y } })), exceededTransferLimit: from + 1000 < all.length });
    }
    if (u.host.startsWith('geocoding')) return calls.geocode++, json(route, q.get('name').startsWith('united') ? { results: [{ name: 'United States', latitude: 39, longitude: -98, country: 'United States', country_code: 'US', feature_code: 'PCLI' }] } : q.get('name').startsWith('india') ? { results: [{ name: 'India', latitude: 22, longitude: 79, country: 'India', country_code: 'IN', feature_code: 'PCLI' }] } : q.get('name').startsWith('austr') ? { results: [{ name: 'Australia', latitude: -25, longitude: 135, country: 'Australia', country_code: 'AU', feature_code: 'PCLI' }] } : q.get('name').startsWith('nur') ? { results: [{ name: 'Nuremberg', latitude: 49.45, longitude: 11.08, country: 'Germany', admin1: 'Bavaria' }] } : q.get('name').startsWith('zz') ? {} : { results: [{ name: 'Lucknow', latitude: 26.84, longitude: 80.92, country: 'India', admin1: 'Uttar Pradesh' }, { name: '<img src=x onerror=alert(1)>', latitude: 1, longitude: 1, country: 'Test' }] });
    if (u.host === 'api.waqi.info') {
      calls.stations++;
      if (q.get('token') !== 'good') return json(route, { status: 'error', data: 'Invalid key' });
      const iso = new Date().toISOString();
      if (u.pathname.startsWith('/feed')) return json(route, { status: 'ok', data: { aqi: 77, idx: 5, city: { name: 'Mock station', geo: [48, 11] }, dominentpol: 'pm25', iaqi: { pm25: { v: 77 }, no2: { v: 12 } }, time: { iso }, attributions: [{ name: 'Mock agency', url: 'https://example.org/' }] } });
      const [s, w, n, e] = q.get('latlng').split(',').map(Number);
      // Seven on real towns, the rest scattered over the box.
      const towns = [[-33.87, 151.2], [-37.81, 144.96], [-27.47, 153.03], [-31.95, 115.86], [-34.93, 138.6], [-35.28, 149.13], [-42.88, 147.33]].map(([lat, lon], i) => ({ uid: 100 + i, lat, lon, aqi: String(30 + i * 22), station: { name: `Town station ${i}`, time: iso } }));
      if (s < -35 && n > -25) return json(route, { status: 'ok', data: towns });
      return json(route, { status: 'ok', data: Array.from({ length: 40 }, (_, i) => ({ uid: i + 1, lat: s + ((n - s) * ((i * 7) % 40)) / 40, lon: w + ((e - w) * i) / 40, aqi: i ? String(20 + i * 4) : '-', station: { name: `Station ${i}`, time: iso } })) });
    }
    calls.tiles++;
    return route.abort();
  });
}
