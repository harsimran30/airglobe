/**
 * Draws four ridgelines at 1, 4, 12 and 30 km, faded by the extinction that this much PM2.5 causes.
 * Contrast at distance d falls as exp(-β·d); β = clean-air scattering + mass × efficiency.
 */
const CLEAN_AIR = 0.012; // 1/km
const PER_UG = 0.004; // 1/km per µg/m³ (about 4 m²/g, dry fine particles)
const RIDGES = [
  { km: 30, base: 0.5, amp: 0.13, freq: 2.1, phase: 0.4 },
  { km: 12, base: 0.62, amp: 0.1, freq: 3.3, phase: 2.2 },
  { km: 4, base: 0.74, amp: 0.07, freq: 4.7, phase: 4.1 },
  { km: 1, base: 0.87, amp: 0.05, freq: 6.1, phase: 1.3 },
];

type Rgb = [number, number, number];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Rgb;
const css = (c: Rgb) => `rgb(${c.map(Math.round).join()})`;

const extinction = (pm25: number) => CLEAN_AIR + PER_UG * pm25;
/** Koschmieder visual range, km. */
export const visualRangeKm = (pm25: number): number => 3.912 / extinction(pm25);

export function drawSky(canvas: HTMLCanvasElement, pm25: number): void {
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  const g = canvas.getContext('2d');
  if (!g || !w || !hgt) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = w * dpr;
  canvas.height = hgt * dpr;
  g.scale(dpr, dpr);

  const haze = 1 - Math.exp(-pm25 / 70);
  const airlight = mix([205, 224, 232], [186, 160, 118], haze);
  const zenith = mix([62, 128, 184], [150, 128, 98], haze);
  const sky = g.createLinearGradient(0, 0, 0, hgt * 0.75);
  sky.addColorStop(0, css(zenith));
  sky.addColorStop(1, css(airlight));
  g.fillStyle = sky;
  g.fillRect(0, 0, w, hgt);

  for (const r of RIDGES) {
    const transmitted = Math.exp(-extinction(pm25) * r.km);
    g.fillStyle = css(mix(airlight, [38, 52, 48], transmitted));
    g.beginPath();
    g.moveTo(0, hgt);
    for (let x = 0; x <= w + 2; x += 2) {
      const u = (x / Math.max(w, 360)) * r.freq + r.phase;
      const y = Math.sin(u) * 0.6 + Math.sin(u * 2.7 + 1) * 0.28 + Math.sin(u * 6.3) * 0.12;
      g.lineTo(x, (r.base - y * r.amp) * hgt);
    }
    g.lineTo(w, hgt);
    g.fill();
  }
}
