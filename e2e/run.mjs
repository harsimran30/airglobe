// Drives the built app in Chrome against mocked APIs. Usage: npm run test:e2e  (CHROME=/path to override)
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { calls, faults, mock } from './mock.mjs';

const root = new URL('..', import.meta.url).pathname;
execSync('npx vite build --mode e2e', { cwd: root, stdio: 'ignore' });
const TYPES = { html: 'text/html', js: 'text/javascript', png: 'image/png', webmanifest: 'application/manifest+json', json: 'application/json' };
const serve = () => createServer((req, res) => {
  const file = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  try {
    res.setHeader('content-type', TYPES[file.split('.').pop()] ?? 'text/plain').end(readFileSync(`${root}dist-e2e/${file.replaceAll('..', '')}`));
  } catch {
    res.writeHead(404).end();
  }
}).listen(0);
const server = serve();
const url = `http://localhost:${server.address().port}/`;
mkdirSync(`${root}e2e/shots`, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--js-flags=--expose-gc'] });
const errors = [];
let failed = 0;
const step = async (name, fn) => {
  const t = Date.now();
  try {
    const note = await fn();
    console.log(`ok   ${name} (${Date.now() - t} ms)${note ? ` - ${note}` : ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${String(e.message).split('\n').slice(0, 6).join('\n     ')}`);
  }
};
async function open(viewport, o = {}, hash = '') {
  const ctx = await browser.newContext({ viewport, hasTouch: viewport.width < 900, isMobile: viewport.width < 900, deviceScaleFactor: 1.5, timezoneId: 'Asia/Karachi', serviceWorkers: 'block', ...o });
  await mock(ctx);
  await ctx.addInitScript(() => {
    const live = (window.__blobs = new Set());
    const { createObjectURL: make, revokeObjectURL: free } = URL;
    URL.createObjectURL = (b) => { const u = make.call(URL, b); live.add(u); return u; };
    URL.revokeObjectURL = (u) => { live.delete(u); free.call(URL, u); };
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/ERR_FAILED|Failed to load resource/.test(m.text()) && errors.push(m.text()));
  await page.goto(url + hash);
  return { ctx, page };
}
const shot = (page, n) => page.screenshot({ path: `${root}e2e/shots/${n}.png` });
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 20_000 });
// Vite's inline worker revokes its URL from inside the worker, so ask the browser which URLs still resolve.
const liveBlobs = (page) => page.evaluate(async () => (await Promise.all([...window.__blobs].map((u) => fetch(u).then(() => 1, () => 0)))).reduce((a, b) => a + b, 0));
const h1 = (page) => page.locator('h1').innerText();

const { ctx, page } = await open({ width: 390, height: 844 });

await step('loads 450 cities and states the finding', async () => {
  await until(page, () => /of 450 cities/.test(document.querySelector('h1')?.textContent ?? ''));
  await page.waitForTimeout(1500);
  await shot(page, '1-world');
  return h1(page);
});
await step('does not download the 4 MB sensor file at world zoom', () => assert.equal(calls.sensors, 0));
await step('nothing overflows a 360px screen', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  const over = await page.evaluate(() => [...document.querySelectorAll('#panel *, header *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.deepEqual(over, []);
});
await step('opens a city from the ranking', async () => {
  await page.click('.tabs button:nth-child(1)');
  await page.waitForTimeout(300);
  await shot(page, '2-list');
  await page.click('.row >> nth=0');
  await until(page, () => document.querySelectorAll('.bars i').length === 72);
  await page.waitForTimeout(1200);
  await shot(page, '3-detail');
  return h1(page);
});
await step('hourly chart answers to arrow keys', async () => {
  await page.focus('.bars');
  const before = await page.locator('.readout').innerText();
  await page.keyboard.press('ArrowRight');
  assert.notEqual(await page.locator('.readout').innerText(), before);
});
let airBefore = 0;
await step('saves a place across reloads', async () => {
  const name = await h1(page);
  await page.click('.star');
  await page.click('.hero .round:not(.star, .share)');
  airBefore = calls.air;
  await page.reload();
  await until(page, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await page.click('.tabs button:nth-child(3)');
  await until(page, () => /^\d+$/.test(document.querySelector('.row em')?.textContent ?? ''));
  assert.match(await page.locator('.row').innerText(), new RegExp(name));
});
await step('reload used the stored forecast, not the network', () => assert.equal(calls.air - airBefore, 1, 'only the saved place'));
await step('search shows results and escapes hostile names', async () => {
  await page.fill('#search', 'luck');
  await until(page, () => document.querySelectorAll('#results [role=option]').length === 2);
  assert.equal(await page.locator('#results img').count(), 0);
  await page.keyboard.press('Enter');
  await until(page, () => document.querySelector('h1')?.textContent === 'Lucknow' && document.querySelectorAll('.bars i').length);
});
await step('fast typing sends one lookup', async () => {
  const n = calls.geocode;
  await page.type('#search', 'zzzzzz', { delay: 20 });
  await until(page, () => /Nothing found/.test(document.querySelector('#results')?.textContent ?? ''));
  assert.equal(calls.geocode, n + 1);
  await page.fill('#search', '');
});
await step('searching a country frames it and lists its towns, not the world sample', async () => {
  await page.fill('#search', 'australia');
  await until(page, () => document.querySelector('#results [role=option]'));
  await page.keyboard.press('Enter');
  await until(page, () => /^Australia: unhealthy air in \d+ of \d+ places/.test(document.querySelector('h1')?.textContent ?? ''));
  await page.waitForTimeout(1500);
  const n = await page.locator('.row').count();
  assert.ok(n >= 35, `only ${n} places`);
    await shot(page, '8-australia');
  return h1(page);
});
await step('India shows live monitors with no token', async () => {
  await page.fill('#search', 'india');
  // Enter straight away, before the lookup has answered
  await page.keyboard.press('Enter');
  await until(page, () => /^India: .* places/.test(document.querySelector('h1')?.textContent ?? '') && /[1-9]\d* measured/.test(document.querySelector('.overview').textContent));
  assert.match(await page.locator('.overview').innerText(), /Live readings checked at/);
  await page.waitForTimeout(1200);
  await shot(page, '10-india');
  await page.locator('.row', { hasText: 'Official station' }).first().click();
  await until(page, () => /Official station/.test(document.querySelector('.headline')?.textContent ?? ''));
  await page.waitForTimeout(2500);
  await shot(page, '12-delhi');
  assert.match(await page.locator('.detail').innerText(), /Same air: India AQI \d+ · WHO scale \d+\+?/);
  await page.click('.hero .round:not(.star, .share)');
  return (await page.locator('.overview .muted').first().innerText()).slice(0, 60);
});
await step('the US on a phone zooms far enough to show live monitors', async () => {
  await page.fill('#search', 'united states');
  await page.keyboard.press('Enter');
  await until(page, () => /^United States: .* places/.test(document.querySelector('h1')?.textContent ?? '') && /[1-9]\d* measured/.test(document.querySelector('.overview').textContent));
  await page.waitForTimeout(1500);
  await shot(page, '13-us');
  return (await page.locator('.overview .muted').first().innerText()).slice(0, 60);
});
await step('zooming further draws the individual sensors', async () => {
  await page.fill('#search', 'luck');
  await until(page, () => document.querySelectorAll('#results [role=option]').length === 2);
  await page.keyboard.press('Enter');
  await until(page, () => /Sensors [\d,]+/.test(document.querySelector('.chips').textContent));
  await page.waitForTimeout(2500);
  await shot(page, '11-lucknow');
  await page.click('.hero .round:not(.star, .share)');
  const before = calls.sensors;
  return `${calls.openaq} OpenAQ requests so far, ${before} for the 4 MB file`;
});
await step('rejects a bad station token, accepts a good one', async () => {
  await page.click('.chips button:nth-child(3)');
  await page.fill('#token', 'bad');
  await page.evaluate(() => (dispatchEvent(new Event('resize')), document.querySelector('.chips button').click())); // force background refreshes
  await page.waitForTimeout(900);
  assert.equal(await page.inputValue('#token'), 'bad');
  await page.evaluate(() => document.querySelector('.chips button').click());
  await page.click('form button');
  await until(page, () => /did not accept/.test(document.querySelector('.error')?.textContent ?? ''));
  await page.fill('#token', 'good');
  await page.click('form button');
  await until(page, () => document.querySelector('.chips button:nth-child(3)').getAttribute('aria-pressed') === 'true');
});
await step('station readings replace the model in nearby towns', async () => {
  await until(page, () => /[1-9]\d* measured/.test(document.querySelector('.overview')?.textContent ?? ''));
  await page.waitForTimeout(800);
  await shot(page, '9-australia-live');
  await page.locator('.row', { hasText: 'Official station' }).first().click();
  await until(page, () => /Official station/.test(document.querySelector('.headline')?.textContent ?? ''));
  return (await page.locator('.headline').innerText()).replaceAll('\n', ' ');
});
await ctx.close();

const desk = await open({ width: 1280, height: 800 }, { timezoneId: 'Europe/Berlin' });
const p = desk.page;
await step('zooming in loads 11,000 sensors through the worker, not the UI thread', async () => {
  await until(p, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await shot(p, '4-desktop');
  await p.fill('#search', 'nuremberg');
  await until(p, () => document.querySelector('#results [role=option]'));
  await p.keyboard.press('Enter');
  await p.waitForTimeout(1500);
  await p.mouse.move(840, 420);
  for (let i = 0; i < 6; i++) { await p.mouse.wheel(0, 240); await p.waitForTimeout(120); }
  await until(p, () => /Sensors [\d,]+/.test(document.querySelector('.chips').textContent));
  await p.waitForTimeout(2500);
  await shot(p, '5-sensors');
  const fromUi = await p.evaluate(() => performance.getEntriesByType('resource').filter((r) => /sensor\.community|open-meteo|arcgis/.test(r.name)).length);
  assert.equal(fromUi, 0, 'API calls made on the UI thread');
});
await step('blob URLs are revoked after use', async () => assert.equal(await liveBlobs(p), 1, 'only MapLibre\'s worker URL may remain'));
await step('clicking a cluster zooms in, clicking a sensor opens it', async () => {
  // Town dots off, so clicks land on sensors rather than walking the map from town to town
  await p.click('.chips button:nth-child(1)');
  await p.waitForTimeout(500);
  for (let i = 0; i < 120; i++) {
    await p.mouse.click(460 + ((i * 197) % 740), 150 + ((i * 131) % 560));
    await p.waitForTimeout(220);
    if (/^Sensor \d/.test(await h1(p))) break;
  }
  await until(p, () => /^Sensor \d/.test(document.querySelector('h1').textContent) && document.querySelector('.detail .bars'));
  await p.waitForTimeout(800);
  await shot(p, '6-sensor-detail');
  return h1(p);
});
await step('survives a provider outage and says so', async () => {
  faults.sensors = (r) => r.fulfill({ status: 500, headers: { 'access-control-allow-origin': '*' }, body: 'down' });
  await p.click('.chips button:nth-child(2)');
  await p.click('.chips button:nth-child(2)');
  await until(p, () => /Sensor\.Community answered 500/.test(document.querySelector('.status').textContent));
  faults.sensors = null;
});
await desk.ctx.close();

await step("starts on India's scale in India, and switches without new requests", async () => {
  const { ctx: c, page: q } = await open({ width: 390, height: 844 }, { timezoneId: 'Asia/Kolkata' });
  await until(q, () => /^Poor air in \d+ of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await q.fill('#search', 'india');
  await q.keyboard.press('Enter');
  await until(q, () => /^India: poor air/.test(document.querySelector('h1')?.textContent ?? '') && /[1-9]\d* measured/.test(document.querySelector('.overview').textContent));
  await q.waitForTimeout(1500);
  await shot(q, '14-india-scale');
  const india = await h1(q);
  const before = calls.air;
  await q.click('.pick button:nth-child(1)');
  await until(q, () => /^India: unhealthy air/.test(document.querySelector('h1').textContent));
  assert.equal(calls.air, before);
  const us = await h1(q);
  await q.click('.pick button:nth-child(2)');
  await until(q, () => /^India: poor air/.test(document.querySelector('h1').textContent));
  await q.click('.pick button:nth-child(3)');
  await until(q, () => /^India: air above the WHO guideline in/.test(document.querySelector('h1').textContent));
  assert.equal(calls.air, before);
  await q.waitForTimeout(800);
  await shot(q, '16-who');
  await q.locator('.row').first().click();
  await until(q, () => /Same air: US AQI \d+ · India AQI \d+/.test(document.querySelector('.detail')?.textContent ?? '') && document.querySelector('.bars'));
  await q.waitForTimeout(1200);
  await shot(q, '17-who-detail');
  await q.click('.hero .round:not(.star, .share)');
  await q.click('.pick button:nth-child(2)');
  await until(q, () => /^India: poor air/.test(document.querySelector('h1').textContent));
  await q.click('.chips button:nth-child(3)');
  await until(q, () => /only publishes the US index/.test(document.querySelector('.status').textContent));
  await q.reload();
  await until(q, () => /^Poor air/.test(document.querySelector('h1')?.textContent ?? ''));
  await c.close();
  return `${india} / ${us}`;
});
await step('opens on my place with its live station, and keeps it fresh', async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1.5, timezoneId: 'Asia/Kolkata', serviceWorkers: 'block' });
  await mock(c);
  const q = await c.newPage();
  q.on('pageerror', (e) => errors.push(`home: ${e.message}`));
  const ready = () => until(q, () => document.querySelector('h1')?.textContent === 'Delhi' && /Official station/.test(document.querySelector('.headline').textContent) && document.querySelectorAll('.bars i').length === 72);
  await q.goto(`${url}#at=28.65,77.22&name=Delhi&in=India`);
  await ready();
  await q.click('.home');
  await q.click('.hero .round:not(.star, .share)');
  assert.equal(new URL(q.url()).hash, '');
  await q.clock.install();
  await q.goto(url);
  await q.reload();
  await ready();
  await q.waitForTimeout(1500);
  const plan = await q.locator('.plan').innerText();
  assert.match(plan, /Cleanest time to be out|No daytime stretch/);
  await shot(q, '15-home');
  const age = () => q.locator('.headline .muted').innerText();
  const first = await age();
  // The worker keeps real time, so watch for the page asking it again
  await q.evaluate(() => {
    window.__asked = [];
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) { window.__asked.push(m?.method); return send.call(this, m, ...rest); };
  });
  await q.clock.fastForward('05:05');
  await until(q, () => window.__asked.includes('nearby') && window.__asked.includes('point'));
  assert.equal(await h1(q), 'Delhi');
  await q.click('.home');
  await q.goto('about:blank');
  await q.goto(url);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await c.close();
  return `${plan} (${first})`;
});
await step('a shared link opens its place, cannot inject markup, and a bad one is ignored', async () => {
  const { ctx: c, page: q } = await open({ width: 390, height: 844 }, { permissions: ['clipboard-read', 'clipboard-write'] }, '#at=26.84,80.92&name=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E');
  await until(q, () => document.querySelector('h1')?.textContent.startsWith('<img'));
  assert.equal(await q.locator('#panel img').count(), 0);
  await q.evaluate(() => { Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }); });
  await q.click('.share');
  await until(q, () => /Link copied/.test(document.querySelector('.status').textContent));
  assert.match(await q.evaluate(() => navigator.clipboard.readText()), /#at=26\.84%2C80\.92&name=/);
  await q.evaluate(() => { location.hash = '#at=-33.87,151.2&name=Sydney'; });
  await until(q, () => document.querySelector('h1')?.textContent === 'Sydney');
  await q.goto('about:blank');
  await q.goto(`${url}#at=999,1`);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await c.close();
});
await step('a tapped point is named after the nearest town', async () => {
  const { ctx: c, page: q } = await open({ width: 1280, height: 800 }, { timezoneId: 'Europe/Berlin' }, '#at=48.3,11.3&name=x');
  await until(q, () => document.querySelector('h1')?.textContent === 'x');
  await q.waitForTimeout(1500);
  await q.click('.chips button:nth-child(1)');
  await q.click('.chips button:nth-child(2)');
  await q.waitForTimeout(800);
  await q.mouse.click(1100, 300);
  await until(q, () => /^Near \S/.test(document.querySelector('h1').textContent));
  const name = await h1(q);
  await c.close();
  return name;
});
await step('installs, and opens offline with the stored forecast', async () => {
  const own = serve();
  const site = `http://localhost:${own.address().port}/`;
  const c = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await mock(c);
  const q = await c.newPage();
  q.on('pageerror', (e) => errors.push(`offline: ${e.message}`));
  await q.goto(site);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await q.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await c.newCDPSession(q);
  const { errors: manifestErrors, data } = await cdp.send('Page.getAppManifest');
  assert.deepEqual(manifestErrors, []);
  assert.equal(JSON.parse(data).display, 'standalone');
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
  const stored = await q.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url)))).flat());
  assert.ok(stored.every((u) => u.startsWith(site)), 'only app files are stored');
  // Really gone: the host is shut down and every API refuses
  own.closeAllConnections();
  await new Promise((done) => own.close(done));
  await c.unrouteAll();
  await c.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await q.reload();
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  assert.equal(await q.locator('.scale').count(), 1);
  await c.close();
  return `${stored.length} files stored`;
});
await step('an open page refreshes itself every 5 minutes', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mock(c);
  const q = await c.newPage();
  await q.clock.install();
  await q.goto(url);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await q.fill('#search', 'nuremberg');
  await until(q, () => document.querySelector('#results [role=option]'));
  await q.keyboard.press('Enter');
  await until(q, () => /Sensors [\d,]+/.test(document.querySelector('.chips').textContent));
  const start = calls.sensors;
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await q.clock.fastForward('05:05');
    await q.waitForTimeout(2500);
    seen.push(calls.sensors - start);
  }
  await c.close();
  assert.deepEqual(seen, [1, 2, 3], `sensor downloads after 5, 10 and 15 minutes: ${seen}`);
  return `downloads after 5, 10, 15 min: ${seen.join(', ')}`;
});
await step('without WebGL the lists and details still work', async () => {
  const b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--disable-gpu', '--disable-3d-apis'] });
  const c = await b.newContext({ viewport: { width: 390, height: 844 } });
  await mock(c);
  const q = await c.newPage();
  q.on('pageerror', (e) => errors.push(`no WebGL: ${e.message}`));
  await q.goto(url);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  assert.ok(await q.locator('.nomap-note').isVisible());
  await q.click('.row >> nth=0');
  await until(q, () => document.querySelectorAll('.bars i').length === 72);
  await b.close();
});

await step('works opened straight from disk (opaque origin)', async () => {
  const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await mock(c);
  const q = await c.newPage();
  q.on('pageerror', (e) => errors.push(`file: ${e.message}`));
  await q.goto(`file://${root}dist-e2e/index.html`);
  await until(q, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  await q.fill('#search', 'nuremberg');
  await until(q, () => document.querySelector('#results [role=option]'));
  await q.keyboard.press('Enter');
  await until(q, () => /Sensors 1[\d,]+/.test(document.querySelector('.chips').textContent));
  await q.waitForTimeout(1500);
  await shot(q, '7-file');
  await c.close();
});

const soak = await open({ width: 1280, height: 800 });
await step('leak soak: 25 full start/dispose cycles', async () => {
  const s = soak.page;
  const cdp = await soak.ctx.newCDPSession(s);
  const cycle = () => s.evaluate(async () => {
    window.__app.dispose();
    history.replaceState(null, '', '/');
    window.__app.start();
    for (let i = 0; i < 200 && !/of 450/.test(document.querySelector('h1')?.textContent ?? ''); i++) await new Promise((r) => setTimeout(r, 25));
    document.querySelector('.row').click();
    for (let i = 0; i < 200 && !document.querySelector('.bars'); i++) await new Promise((r) => setTimeout(r, 25));
  });
  const measure = async () => {
    await s.evaluate(() => window.__app.dispose());
    await s.waitForTimeout(400);
    for (let i = 0; i < 3; i++) await cdp.send('HeapProfiler.collectGarbage');
    const m = Object.fromEntries((await (await cdp.send('Performance.enable'), cdp.send('Performance.getMetrics'))).metrics.map((x) => [x.name, x.value]));
    return { heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(1), nodes: m.Nodes, listeners: m.JSEventListeners, workers: s.workers().length, blobs: await liveBlobs(s) };
  };
  await until(s, () => /of 450/.test(document.querySelector('h1')?.textContent ?? ''));
  for (let i = 0; i < 5; i++) await cycle();
  const a = await measure();
  await s.evaluate(() => window.__app.start());
  for (let i = 0; i < 20; i++) await cycle();
  const b = await measure();
  assert.equal(b.workers, 0, 'workers left running');
  // One is tolerated: a worker terminated while still booting can't revoke Vite's inline-worker URL.
  assert.ok(b.blobs <= 1, `${b.blobs} blob URLs left alive`);
  assert.ok(b.heapMB - a.heapMB < 4, `heap grew ${a.heapMB} to ${b.heapMB} MB`);
  assert.ok(b.listeners <= a.listeners + 5, `listeners ${a.listeners} to ${b.listeners}`);
  assert.ok(b.nodes <= a.nodes + 400, `nodes ${a.nodes} to ${b.nodes}`);
  return `after 5: ${JSON.stringify(a)}; after 25: ${JSON.stringify(b)}`;
});
await soak.ctx.close();

await step('no uncaught errors', () => assert.deepEqual([...new Set(errors)], []));
await browser.close();
server.close();
process.exit(failed ? 1 : 0);
