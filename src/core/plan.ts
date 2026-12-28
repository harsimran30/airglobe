const HOUR = 3_600_000;
/** Whole stretch must fall in these local hours: 3 AM is often cleanest and rarely useful. */
const DAY_START = 6;
const DAY_END = 22;

export interface CleanStretch {
  /** Epoch ms, on the hour. */
  from: number;
  to: number;
  /** Mean PM2.5 of the stretch over the level now: 0.6 is 40% cleaner. */
  ratio: number;
}

/**
 * The cleanest daytime stretch in the next 24 hours. It uses raw hourly PM2.5, not the AQI, whose NowCast
 * averages the last 12 hours and so shows clean air hours after it arrived.
 */
export function cleanestStretch(pm25: readonly (number | null)[], start: number, now: number, utcOffsetSec: number, hours = 3): CleanStretch | null {
  const first = Math.floor((now - start) / HOUR);
  const level = pm25[first];
  if (!level) return null;
  let best: CleanStretch | null = null;
  for (let i = first; i + hours <= first + 24; i++) {
    const from = start + i * HOUR;
    const local = new Date(from + utcOffsetSec * 1000).getUTCHours();
    if (local < DAY_START || local + hours > DAY_END) continue;
    const window = pm25.slice(i, i + hours);
    if (window.length < hours || window.some((v) => v == null)) continue;
    const ratio = (window as number[]).reduce((a, b) => a + b, 0) / hours / level;
    if (!best || ratio < best.ratio) best = { from, to: from + hours * HOUR, ratio };
  }
  return best;
}
