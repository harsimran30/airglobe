// Renders the app icons from one SVG. Usage: node scripts/build-icons.mjs  (CHROME=/path to override)
import { chromium } from 'playwright-core';

/** Hills fading into haze under an orange sun. `inset` keeps the art inside Android's round mask. */
const svg = (inset, round) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<defs><clipPath id="c"><rect width="100" height="100" rx="${round}"/></clipPath></defs>
<g clip-path="url(#c)"><rect width="100" height="100" fill="#22282b"/>
<g transform="translate(50 50) scale(${1 - inset}) translate(-50 -50)">
<circle cx="66" cy="35" r="17" fill="#ff9233"/>
<path d="M-60 58Q-10 46 14 53T52 47T90 55T170 50V170H-60Z" fill="#8f9a99"/>
<path d="M-60 70Q-5 60 22 66T64 61T104 69T170 62V170H-60Z" fill="#5d6869"/>
<path d="M-60 84Q0 74 30 79T78 76T112 82T170 78V170H-60Z" fill="#353d40"/>
</g></g></svg>`;

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome' });
for (const [file, size, inset, round] of [['icon-192', 192, 0, 20], ['icon-512', 512, 0, 20], ['icon-maskable-512', 512, 0.18, 0], ['apple-touch-icon', 180, 0.05, 0]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg(inset, round)}`);
  await page.screenshot({ path: new URL(`../public/${file}.png`, import.meta.url).pathname, omitBackground: true });
  await page.close();
}
await browser.close();
