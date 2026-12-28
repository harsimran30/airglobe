// Main-thread cost of the common gestures on a throttled phone, against mocked APIs. Usage: node e2e/bench.mjs
// The software renderer makes frame rates meaningless here, so this counts work and visible settling instead.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { mock } from './mock.mjs';

const root = new URL('..', import.meta.url).pathname;
execSync('npx vite build --mode e2e', { cwd: root, stdio: 'ignore' });
const html = readFileSync(`${root}dist-e2e/index.html`);
const server = createServer((_, res) => res.setHeader('content-type', 'text/html').end(html)).listen(0);
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });

async function run(label, viewport, mobile) {
  const ctx = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile, deviceScaleFactor: 1, timezoneId: 'Asia/Karachi', serviceWorkers: 'block' });
  await mock(ctx);
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.__long = [];
    new PerformanceObserver((l) => window.__long.push(...l.getEntries().map((e) => e.duration))).observe({ type: 'longtask', buffered: true });
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const measure = async (name, fn) => {
    await page.evaluate(() => { window.__long = []; });
    const a = await metrics();
    const t = Date.now();
    const note = await fn();
    const b = await metrics();
    const ms = (k) => Math.round((b[k] - a[k]) * 1000);
    const long = await page.evaluate(() => window.__long.map(Math.round).sort((x, y) => y - x));
    console.log(`${label} | ${name.padEnd(26)} | script ${String(ms('ScriptDuration')).padStart(5)} | layout ${String(ms('LayoutDuration') + ms('RecalcStyleDuration')).padStart(4)} | longest ${String(long[0] ?? 0).padStart(4)} | >50ms: ${String(long.length).padStart(2)} | wall ${Date.now() - t}${note ? ` | ${note}` : ''}`);
  };
  const h1 = (re) => page.waitForFunction((s) => new RegExp(s).test(document.querySelector('h1')?.textContent ?? ''), re, { timeout: 40_000 });
  const cx = mobile ? viewport.width / 2 : 800;
  const cy = mobile ? 330 : 400;

  await measure('first load', async () => { await page.goto(`http://localhost:${server.address().port}/`); await h1('of 450'); });
  await page.waitForTimeout(3000);
  await measure('search country', async () => { await page.fill('#search', 'india'); await page.keyboard.press('Enter'); await h1('^India'); });
  await page.waitForTimeout(6000);
  await measure('drag map', async () => {
    await page.mouse.move(cx, cy); await page.mouse.down();
    for (let i = 0; i < 60; i++) await page.mouse.move(cx + Math.sin(i / 9) * 90, cy + Math.cos(i / 9) * 50);
    await page.mouse.up();
  });
  await page.waitForTimeout(4000);
  if (!mobile) await measure('hover map', async () => { for (let i = 0; i < 80; i++) await page.mouse.move(cx - 200 + i * 5, cy + (i % 7) * 9); });
  await measure('wheel zoom in', async () => { for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -180); await page.waitForTimeout(60); } await page.waitForTimeout(2500); });
  if (mobile) await measure('sheet up and down', async () => { for (let i = 0; i < 3; i++) { await page.click('.handle'); await page.waitForTimeout(400); } });
  await measure('open and close a place', async () => { await page.locator('.row').first().evaluate((e) => e.click()); await page.waitForTimeout(1500); await page.locator('.hero .round:not(.star, .share)').evaluate((e) => e.click()); await page.waitForTimeout(600); });
  await ctx.close();
}
await run('phone  ', { width: 390, height: 844 }, true);
await run('desktop', { width: 1280, height: 800 }, false);
await browser.close();
server.close();
