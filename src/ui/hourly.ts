import { bandOf, type Scale } from '../core/aqi';
import type { PointDetail } from '../core/types';
import { h } from './dom';

const HOUR = 3_600_000;

/** Hourly AQI bars, one day back and two ahead, with a touch, mouse and arrow-key readout. */
export function hourlyChart(d: PointDetail, scale: Scale, now = Date.now()): HTMLElement {
  const { start, aqi } = d.hourly;
  const known = aqi.filter((v): v is number => v != null);
  if (!known.length) return h('p', { class: 'muted' }, 'No hourly data for this place.');
  const top = Math.max(scale.limit, ...known) * 1.05;
  const nowIndex = Math.max(0, Math.min(aqi.length - 1, Math.floor((now - start) / HOUR)));
  const clock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  const label = (i: number) => clock.format(start + i * HOUR + d.utcOffsetSec * 1000);

  const readout = h('output', { class: 'readout' });
  const bars = aqi.map((v, i) =>
    h('i', { class: i < nowIndex ? 'past' : '', style: v == null ? 'height:0' : `height:${(v / top) * 100}%;background:${bandOf(v, scale).color}` }),
  );
  let selected = -1;
  const select = (i: number) => {
    bars[selected]?.classList.remove('on');
    selected = Math.max(0, Math.min(aqi.length - 1, i));
    bars[selected]!.classList.add('on');
    const v = aqi[selected];
    readout.textContent = `${selected === nowIndex ? 'Now' : label(selected)}: ${v == null ? 'no data' : `${v}, ${bandOf(v, scale).name.toLowerCase()}`}`;
  };

  const plot = h(
    'div',
    {
      class: 'bars',
      tabindex: 0,
      role: 'group',
      'aria-label': `Hourly AQI from ${label(0)} to ${label(aqi.length - 1)}. Lowest ${Math.min(...known)}, highest ${Math.max(...known)}. Use the arrow keys to read each hour.`,
      onpointermove: (e: PointerEvent) => {
        const r = plot.getBoundingClientRect();
        select(Math.floor(((e.clientX - r.left) / r.width) * aqi.length));
      },
      onpointerleave: () => select(nowIndex),
      onkeydown: (e: KeyboardEvent) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!step) return;
        e.preventDefault();
        select(selected + step);
      },
    },
    h('b', { style: `bottom:${(scale.limit / top) * 100}%` }, String(scale.limit)),
    ...bars,
  );
  select(nowIndex);
  return h(
    'div',
    { class: 'hourly' },
    readout,
    plot,
    h('div', { class: 'axis' }, h('span', {}, '24 h ago'), h('span', { style: `left:${(nowIndex / aqi.length) * 100}%` }, 'Now'), h('span', {}, 'In 2 days')),
  );
}
