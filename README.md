# airglobe

Live AQI for the whole planet: a globe of 450 cities, thousands of government monitors and low-cost sensors, and a 72-hour view of any point you tap.

It is a static site with no backend. `dist/index.html` is the entire app in one file. The files beside it only make it installable and let it open offline.

```
npm install
npm run dev            # local
npm test               # unit and contract tests
node e2e/bench.mjs     # main-thread cost of common gestures on a throttled CPU
npm run test:e2e       # real Chrome against mocked APIs (CHROME=/path to override)
npm run build          # dist/, host the whole folder anywhere
npm run build:preview  # frozen sample data, for places that block outside requests
```

Every push to `main` is tested and deployed to GitHub Pages by `.github/workflows/deploy.yml`: https://harsimran30.github.io/airglobe/

Any other static host works too. For Azure Static Web Apps, `dist/staticwebapp.config.json` already sets the headers.

Serve it over HTTPS if you want to install it, or want "Air where I am"; browsers block location otherwise.

## Data sources

| Source | What it is | Key | Quirks handled |
|---|---|---|---|
| Open-Meteo (CAMS) | Model, 11 km in Europe, 45 km elsewhere | none | One location returns an object, several return an array. Nulls. Batches that straddle the hour. |
| OpenAQ, via Esri Living Atlas | Government monitors and low-cost sensors worldwide, updated hourly. India (CPCB) and the US (AirNow) come from here. | none | Errors arrive as HTTP 200. The server decides the page size. Indoor units, error codes, future and days-old readings. |
| Sensor.Community | Citizen sensors, last 5 min, ~4.4 MB | none | PPD42NS counts particles, not µg/m³. Timestamps have no zone. Numbers are strings. Saturated (999.9) and dead (0/0) sensors. |
| WAQI | More official stations | free token, optional | Errors arrive as HTTP 200. `time.v` is local time posing as an epoch. AQI is a string, `-` when missing. No boxes across ±180°. |
| OpenFreeMap | Map tiles | none | Optional. A bundled coastline is used until tiles load. |

OpenAQ's own API blocks browser requests (CORS) and needs a key. Esri republishes its latest readings in a public feature layer that does neither. To drop the Esri dependency, put a small proxy in front of OpenAQ's API and change `src/providers/openaq.ts`.

## How fresh it is

| Data | Rechecked | Source changes |
|---|---|---|
| Sensor.Community | 5 min | about every 5 min |
| Places in view | 5 min | with the readings |
| OpenAQ | 10 min | hourly, and readings are often 1 to 3 hours old on arrival (India: 3 to 4) |
| WAQI | 10 min | hourly |
| Model | 10 min check, new fetch every 6 h | hourly values |

Refreshing stops while the tab is hidden or offline and catches up on return. The preview build is frozen and never refreshes.

## Zooming in to a region

Zoomed out, the map shows a 450-city world sample. From zoom 2.3 it shows the places in view instead: up to 80 at a time from a bundled list of ~28 700 (GeoNames, 1 000+ people, 20 km apart), largest first, with smaller towns appearing as you zoom. Searching a country frames all of it.

Each place takes the best value available, and says which one it used:

1. the best official station within 20 km, where each hour of age counts as 4 km of distance (OpenAQ, plus WAQI if you add a token),
2. the median of three or more low-cost sensors within 10 km,
3. the model.

Readings older than 6 hours are ignored. Measured places have a white ring.

## Your place

- **Start screen:** "Open the app here every time" makes any place the first thing the app shows. It rechecks every 5 minutes while open.
- **Cleanest time to be out:** the 3 daytime hours (6:00 to 22:00) in the next 24 with the lowest forecast PM2.5. It uses raw hourly PM2.5, because the NowCast in the AQI trails by hours. It is a model forecast, even where the headline is measured.
- **Links:** the open place is in the URL fragment, which browsers don't send to the server.

## AQI method

Three scales, switched in the panel. The same air gets different numbers on each, so the map uses one at a time and a place's page lists the others. On all three, 100 is the official daily limit; for PM2.5 that is about 35 µg/m³ in the US, 60 in India and 15 for the WHO. The app starts on India's scale in the Indian time zone and on the US one elsewhere.

- **US AQI:** EPA breakpoints from 2024.
- **WHO scale:** the level as a percentage of WHO's 24-hour guideline for PM2.5 (15 µg/m³) or PM10 (45), whichever is worse, up to 999. It is the only one that means the same in every country, but it is this app's own presentation: WHO publishes the guideline, not an index. It compares the current hour with a 24-hour guideline. WHO has no advice per level, so the advice is the EPA's for the same air.
- **India AQI:** CPCB breakpoints for PM2.5 and PM10, applied to the current hour. This will not equal CPCB's published AQI, which averages 24 hours and covers up to eight pollutants. CPCB leaves "Severe" open-ended; here it reaches 500 at 380 µg/m³ PM2.5 or 510 µg/m³ PM10. WAQI is off on this scale, because it publishes US index values without concentrations.


Modelled values use the EPA NowCast for PM2.5 and PM10, worked out here from hourly concentrations. Open-Meteo's own `us_aqi` averages particles over 24 hours and trails real changes by hours: for Sydney on 26 Dec 2026 it said 45 while the NowCast said 80. OpenAQ and Sensor.Community readings are converted from the single latest value, so they swing more than a NowCast. WAQI values are shown as reported.

**Terms.** Open-Meteo's free tier is non-commercial (600 calls/min, 10 000/day). WAQI forbids paid use and redistributing cached data, so WAQI responses are never written to disk. Commercial use needs agreements with both. The OpenAQ layer is under Esri's Master License Agreement and Esri does not monitor it around the clock, so check the terms before a public or commercial launch.

## Threads

- **UI thread:** rendering and input only. It makes no data API calls.
- **Data worker** (`src/worker`): all data requests, parsing, unit conversion and caching. Typed RPC with cancellation. Restarts after a crash, up to 3 times a minute.
- **MapLibre's workers:** GeoJSON parsing, clustering, tiles.

There is one data worker, not a pool: the only heavy job is parsing a few MB every five minutes.

Each provider has its own lane (`core/lane.ts`): a concurrency cap plus a weighted token bucket, with user actions ahead of background refreshes. On top sit timeouts, jittered retries, `Retry-After` and a circuit breaker (`core/http.ts`).

## Memory and cleanup

- Sensor data goes worker → UI → MapLibre as one transferred `ArrayBuffer` and a blob URL that is revoked after use. The UI thread never holds the features. (On `file://` and in sandboxed frames, blob URLs can't cross threads, so it falls back to parsing there.)
- OpenAQ is not requested until region zoom (2.3) or until a place is opened or saved, and the 4 MB Sensor.Community file not until zoom 4. Turning a layer off frees its features.
- City forecasts are one `Int16Array` (450 × 13 hours), kept in IndexedDB. One fetch covers 6 hours, so an idle tab uses under a quarter of the free quota.
- Each place seen while zoomed in costs one Open-Meteo call, then is kept for 6 hours (LRU, 4 000 places). Places with a live reading, or already in the world sample, cost nothing. The worst case is 80 calls for a new view, against a free limit of 10 000 a day and 600 a minute per IP address.
- Caches are LRU with expiry. Polling stops in hidden tabs and offline.
- `App.dispose()` tears down listeners, timers, requests, workers and WebGL. The soak test runs 25 start/dispose cycles and fails on growth.

## Known limits

- "Cleanest time to be out" is only as good as the CAMS forecast, which misses very local sources.
- Rate limits are tracked per tab, not across tabs.
- If a worker is killed while still booting, Vite's inline-worker blob URL (~40 KB) stays until the page unloads.
- WAQI's map endpoint (`/map/bounds`) has not been run live: it needs a personal token, and so its parser follows a third-party API description. The station feed was checked live.
