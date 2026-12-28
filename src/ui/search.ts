import { isAbort } from '../core/errors';
import type { Disposer } from '../core/lifecycle';
import type { Place } from '../core/types';
import { h } from './dom';

/** Debounced combobox. Typing again cancels the previous lookup all the way down to the socket. */
export function mountSearch(root: HTMLElement, d: Disposer, find: (q: string, s: AbortSignal) => Promise<Place[]>, choose: (p: Place) => void): void {
  const input = h('input', {
    id: 'search', type: 'search', placeholder: 'Search any place on Earth', autocomplete: 'off', spellcheck: 'false',
    role: 'combobox', 'aria-label': 'Search any place', 'aria-expanded': 'false', 'aria-controls': 'results',
  });
  const results = h('ul', { id: 'results', role: 'listbox', hidden: true });
  root.append(input, results);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let ctl: AbortController | undefined;
  let places: Place[] = [];
  let active = -1;
  let pending = false; // the list on screen, if any, answers an older query
  let enter = false; // Enter came before the answer, so take the first result when it lands

  const close = () => {
    results.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const pick = (p: Place) => {
    input.value = '';
    input.blur();
    close();
    choose(p);
  };
  const show = (message = '') => {
    results.replaceChildren(
      ...(message
        ? [h('li', { class: 'muted' }, message)]
        : places.map((p, i) =>
            h('li', { id: `r${i}`, role: 'option', 'aria-selected': String(i === active), onpointerdown: (e: Event) => (e.preventDefault(), pick(p)) }, p.name, h('small', {}, p.region)),
          )),
    );
    results.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (active >= 0) input.setAttribute('aria-activedescendant', `r${active}`);
  };
  const cancel = () => {
    pending = enter = false;
    clearTimeout(timer);
    ctl?.abort();
  };

  d.listen(input, 'input', () => {
    cancel();
    const q = input.value.trim();
    if (q.length < 2) return close();
    pending = true;
    timer = setTimeout(async () => {
      const mine = (ctl = new AbortController());
      try {
        places = await find(q, mine.signal);
        if (mine.signal.aborted) return;
        active = -1;
        pending = false;
        if (enter && places[0]) return pick(places[0]);
        show(places.length ? '' : `Nothing found for “${q}”`);
      } catch (e) {
        if (isAbort(e)) return;
        pending = false;
        places = [];
        show(e instanceof Error ? e.message : 'Search failed');
      }
    }, 250);
  });
  d.listen(input, 'keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') return cancel(), close();
    if (e.key === 'Enter' && pending) return void (enter = true);
    if (results.hidden || !places.length) return;
    if (e.key === 'Enter') return pick(places[Math.max(0, active)]!);
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    active = (active + step + places.length) % places.length;
    show();
  });
  d.listen(input, 'blur', close);
  d.add(cancel);
}
